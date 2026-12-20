import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { loadConfig } from "../src/config.js";
import type { CrewVoice } from "../src/crew.js";
import { exec as realExec, recordChildrenIn, type Exec, type ExecResult } from "../src/exec.js";
import { NightLog } from "../src/log.js";
import { NightPipeline, type UpgradeSummary } from "../src/pipeline.js";
import { SonarClient } from "../src/sonar.js";
import { TirionWorker } from "../src/tirion.js";

const quietCrew: CrewVoice = { ask: async (_role, _prompt, fallback) => fallback };
const MINUTE = 60_000;
const HEAD = "0123456789abcdef";
const ms = { name: "ms", from: "2.1.2", to: "2.1.3", bump: "patch" as const, dev: false };
const dateFns = { name: "date-fns", from: "2.30.0", to: "4.1.0", bump: "major" as const, dev: false };

const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "", timedOut: false });
const fail = (stderr: string): ExecResult => ({ code: 1, stdout: "", stderr, timedOut: false });

type Override = (command: string, args: readonly string[], world: { fixed: boolean; calls: string[] }) => ExecResult | undefined;

/**
 * A fake machine on a fake clock: git, npm, gh and tirion answer from memory, `sleep` only moves the
 * clock. `npm test` fails on date-fns 4 until Tirion has changed the code. `override` answers first.
 */
function fakeWorld(options: { override?: Override; env?: Record<string, string>; deadlineMinutes?: number; fetch?: typeof fetch } = {}) {
  const root = mkdtempSync(join(tmpdir(), "nightshift-robust-"));
  const workDir = join(root, "work");
  const appDir = join(workDir, "sample-app");
  mkdirSync(appDir, { recursive: true });
  const manifestPath = join(appDir, "package.json");
  writeFileSync(manifestPath, JSON.stringify({ dependencies: { "date-fns": "2.30.0", ms: "2.1.2" } }));
  let now = Date.parse("2026-12-21T22:00:00Z");
  const sleeps: number[] = [];
  const state = { fixed: false, calls: [] as string[] };

  const exec: Exec = async (command, args) => {
    state.calls.push(`${command} ${args.join(" ")}`);
    const answer = options.override?.(command, args, state);
    if (answer) return answer;
    if (command === "tirion") {
      state.fixed = true;
      return ok("fixed the import");
    }
    if (command === "git") return fakeGit(args, state.fixed);
    if (command === "npm" && args[0] === "outdated") {
      return { code: 1, stdout: JSON.stringify({ "date-fns": { current: "2.30.0", latest: "4.1.0" }, ms: { current: "2.1.2", latest: "2.1.3" } }), stderr: "", timedOut: false };
    }
    if (command === "npm" && args[0] === "install") {
      const spec = args[1] ?? "";
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.dependencies[spec.slice(0, spec.lastIndexOf("@"))] = spec.slice(spec.lastIndexOf("@") + 1);
      writeFileSync(manifestPath, JSON.stringify(manifest));
      return ok();
    }
    if (command === "npm" && args[0] === "test") {
      const broken = JSON.parse(readFileSync(manifestPath, "utf8")).dependencies["date-fns"] === "4.1.0" && !state.fixed;
      return broken ? { code: 1, stdout: "TypeError: format is not a function", stderr: "", timedOut: false } : ok("ok 3 tests");
    }
    return ok();
  };

  const config = loadConfig({ NIGHTSHIFT_WORK_DIR: workDir, NIGHTSHIFT_RUNS_DIR: join(root, "runs"), ...options.env }, join(root, "app"));
  const sleep = async (wait: number) => {
    sleeps.push(wait);
    now += wait;
  };
  const clock = () => now;
  const journal = new InMemoryOmegaDurableTaskJournalStore();
  const log = new NightLog(join(root, "runs", "test-run"), () => new Date(now), false);
  const sonar = new SonarClient(config.sonar, options.fetch, sleep, clock);
  const deadline = now + (options.deadlineMinutes ?? 6 * 60) * MINUTE;
  const pipeline = new NightPipeline({ config, exec, log, crew: quietCrew, tirion: new TirionWorker(config, exec), sonar, journal, deadline, sleep, now: clock });
  return { calls: state.calls, log, pipeline, sleeps, workDir, kinds: (kind: string) => log.events().filter((e) => e.kind === kind) };
}

function fakeGit(args: readonly string[], fixed: boolean): ExecResult {
  if (args[0] === "rev-parse") return ok(args[1] === "HEAD" ? `${HEAD}\n` : "true\n");
  if (args[0] === "status") return ok(fixed ? " M sample-app/src/dates.ts\n M sample-app/package.json\n" : "");
  if (args[0] === "remote") return ok("https://github.com/Sarcastic-Soul/nightshift.git\n");
  return ok();
}

test("a network command that fails twice is tried a third time, 10 s and 30 s later", async () => {
  let fetches = 0;
  const world = fakeWorld({
    override: (command, args) => (command === "git" && args[0] === "fetch" && ++fetches <= 2 ? fail("Could not resolve host: github.com") : undefined)
  });
  const plan = await world.pipeline.scanCycle(1);
  assert.equal(plan.selected.length, 2);
  assert.equal(fetches, 3);
  assert.deepEqual(world.sleeps, [10_000, 30_000]);
  assert.deepEqual(world.kinds("retry").map((e) => e.data?.waitSeconds), [10, 30]);
});

test("a step that keeps failing ends the upgrade once as failed and is not planned again", async () => {
  const world = fakeWorld({
    override: (command, args) => (command === "npm" && args[0] === "install" && args[1] === "ms@2.1.3" ? fail("ETIMEDOUT registry.npmjs.org") : undefined)
  });
  const summary = await world.pipeline.upgrade(ms);
  assert.equal(summary.outcome, "failed");
  assert.match(summary.verdict, /the bump step failed: npm install ms@2\.1\.3 .*ETIMEDOUT/);
  assert.equal(world.calls.filter((c) => c.startsWith("npm install ms@2.1.3")).length, 3, "three tries, then the step fails");
  assert.deepEqual(world.kinds("error").map((e) => e.data?.key), ["ms@2.1.3"]);

  // The cycle's plan replayed after a crash still lists it: it is reported, not run again.
  await world.pipeline.upgrade(ms);
  assert.equal(world.calls.filter((c) => c.startsWith("npm install ms@2.1.3")).length, 3);

  const plan = await world.pipeline.scanCycle(2);
  assert.deepEqual(plan.selected.map((c) => c.name), ["date-fns"]);
  assert.ok(plan.skipped.some((s) => s.name === "ms" && s.reason.startsWith("already handled")));
  const results = world.kinds("upgrade_result").filter((e) => e.data?.key === "ms@2.1.3");
  assert.equal(results.length, 1);
  assert.equal((results[0]?.data as UpgradeSummary).outcome, "failed");
  assert.equal(world.kinds("resume").length, 0, "a failed step is no crash");
});

test("an upgrade whose step failed just before a crash still gets its upgrade_result", async () => {
  const world = fakeWorld({
    override: (command, args) => (command === "npm" && args[0] === "install" && args[1] === "ms@2.1.3" ? fail("ETIMEDOUT") : undefined)
  });
  await world.pipeline.upgrade(ms);
  // The process died before logging the result.
  const kept = readFileSync(world.log.eventsPath, "utf8").split("\n").filter((line) => !line.includes('"upgrade_result"'));
  writeFileSync(world.log.eventsPath, kept.join("\n"));
  assert.equal(world.kinds("upgrade_result").length, 0);

  await world.pipeline.scanCycle(2);
  const results = world.kinds("upgrade_result");
  assert.equal(results.length, 1);
  const summary = results[0]?.data as UpgradeSummary;
  assert.equal(summary.outcome, "failed");
  assert.equal(summary.from, "2.1.2");
  assert.match(summary.verdict, /bump step failed/);
});

/** SonarQube says ERROR on #5; the pull request list first shows an older commit, then the pushed one. */
function sonarFetch() {
  const urls: string[] = [];
  let lists = 0;
  const impl = (async (url: URL | string) => {
    const text = String(url);
    urls.push(text);
    let body: unknown = { issues: [{ rule: "ts:S1481", severity: "MINOR", message: "Remove unused x", component: "k:sample-app/src/a.js", line: 3 }] };
    if (text.includes("project_pull_requests")) body = { pullRequests: [{ key: "5", commit: { sha: ++lists === 1 ? "old" : HEAD } }] };
    if (text.includes("project_status")) body = { projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "new_code_smells", actualValue: "1", errorThreshold: "0" }] } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return { impl, urls };
}

test("the SonarQube loop waits for the pushed commit and stops when Tirion changes nothing", async () => {
  const fetch = sonarFetch();
  const world = fakeWorld({
    fetch: fetch.impl,
    env: { NIGHTSHIFT_PUBLISH: "1", SONAR_TOKEN: "t", SONAR_PROJECT_KEY: "k" },
    override: (command, args) => {
      if (command === "tirion") return ok("nothing to change");
      if (command === "gh" && args[1] === "list") return ok("[]");
      if (command === "gh" && args[1] === "create") return ok("https://github.com/Sarcastic-Soul/nightshift/pull/5\n");
      return undefined;
    }
  });
  const summary = await world.pipeline.upgrade(ms);
  assert.equal(summary.outcome, "pr_waiting");
  assert.equal(summary.gate, "ERROR");
  assert.equal(summary.sonarFixAttempts, 1);
  assert.deepEqual(summary.sonarChangedFiles, []);
  assert.ok(!world.calls.some((c) => c.startsWith("git commit")), "nothing to commit");
  assert.ok(world.log.events().some((e) => e.message.includes("Tirion changed nothing for the SonarQube issues on #5")));
  const firstGate = fetch.urls.findIndex((u) => u.includes("project_status"));
  assert.equal(fetch.urls.slice(0, firstGate).filter((u) => u.includes("project_pull_requests")).length, 2, "the gate is read only once SonarQube analysed the pushed commit");
});

test("Tirion that cannot run is waited for and does not use up a fix attempt", async () => {
  let tirionRuns = 0;
  const world = fakeWorld({
    override: (command) => (command === "tirion" && ++tirionRuns === 1 ? fail("Error: usage limit reached, try again later") : undefined)
  });
  const summary = await world.pipeline.upgrade(dateFns);
  assert.equal(summary.outcome, "committed_locally");
  assert.equal(summary.tirionAttempts, 1);
  assert.equal(tirionRuns, 2);
  assert.deepEqual(world.sleeps, [15 * MINUTE]);
  const unavailable = world.kinds("tirion_unavailable");
  assert.equal(unavailable.length, 1);
  assert.equal(unavailable[0]?.role, "tirion");
  assert.equal(unavailable[0]?.data?.retryInMinutes, 15);
  assert.match(String(unavailable[0]?.data?.stderr), /usage limit reached/);
  assert.equal(world.calls.filter((c) => c === "npm test").length, 2, "no test run after the run that did not happen");
});

test("a resumed tirion-fix step throws away the killed run's leftover edits and starts from the clean bump", async () => {
  const world = fakeWorld({
    override: (command, args, state) => {
      if (command !== "git" || args[0] !== "status" || state.fixed) return undefined;
      // The orphaned Tirion edited the source after the tests ran; nothing reset the tree since.
      const tested = state.calls.indexOf("npm test");
      const reset = state.calls.lastIndexOf("git reset --hard");
      return tested >= 0 && reset < tested ? ok(" M sample-app/src/index.js\n") : undefined;
    }
  });
  const summary = await world.pipeline.upgrade(dateFns);
  assert.equal(summary.outcome, "committed_locally");
  assert.equal(summary.tirionAttempts, 1);
  const discarded = world.kinds("leftover_discarded");
  assert.equal(discarded.length, 1);
  assert.equal(discarded[0]?.role, "upgrader");
  assert.equal(discarded[0]?.data?.key, "date-fns@4.1.0");
  assert.match(discarded[0]?.message ?? "", /leftover edits from an interrupted Tirion run/);
  const firstTest = world.calls.indexOf("npm test");
  const reset = world.calls.indexOf("git reset --hard", firstTest);
  const tirion = world.calls.findIndex((c) => c.startsWith("tirion "));
  assert.ok(reset > firstTest && reset < tirion, "reset to HEAD before Tirion runs");
  const bumps = world.calls.map((c, i) => (c.startsWith("npm install date-fns@4.1.0") ? i : -1)).filter((i) => i >= 0);
  assert.equal(bumps.length, 2);
  assert.ok((bumps[1] ?? -1) > reset && (bumps[1] ?? -1) < tirion, "the bump is redone before Tirion runs");
});

test("a first tirion-fix run on a clean tree neither resets nor bumps again", async () => {
  const world = fakeWorld();
  const summary = await world.pipeline.upgrade(dateFns);
  assert.equal(summary.outcome, "committed_locally");
  assert.equal(world.kinds("leftover_discarded").length, 0);
  assert.equal(world.calls.filter((c) => c.startsWith("npm install date-fns@4.1.0")).length, 1);
  assert.ok(!world.calls.slice(world.calls.indexOf("npm test")).includes("git reset --hard"));
});

test("when the shift ends before Tirion can run, the upgrade gives up saying so", async () => {
  const world = fakeWorld({
    deadlineMinutes: 20,
    override: (command) => (command === "tirion" ? fail("Error: usage limit reached") : undefined)
  });
  const summary = await world.pipeline.upgrade(dateFns);
  assert.equal(summary.outcome, "gave_up");
  assert.equal(summary.tirionAttempts, 0);
  assert.match(summary.verdict, /^Tirion could not run: Error: usage limit reached/);
  assert.equal(world.calls.filter((c) => c.startsWith("tirion ")).length, 2);
  assert.deepEqual(world.sleeps, [15 * MINUTE]);
  assert.deepEqual(world.kinds("tirion_unavailable").map((e) => e.data?.retryInMinutes), [15, null]);
});

test("a stale .git/index.lock is removed before syncing", async () => {
  const world = fakeWorld();
  mkdirSync(join(world.workDir, ".git"), { recursive: true });
  const lock = join(world.workDir, ".git", "index.lock");
  writeFileSync(lock, "");
  await world.pipeline.scanCycle(1);
  assert.ok(!existsSync(lock));
  assert.equal(world.kinds("git_lock_removed").length, 1);
});

test("`npm run report` without a run id prints its usage and exits 1", async () => {
  const appDir = join(import.meta.dirname, "..");
  const run = promisify(execFile)(process.execPath, ["--import", "tsx", "src/main.ts", "report"], { cwd: appDir });
  await assert.rejects(run, (error: { code?: number; stderr?: string }) => error.code === 1 && /usage: npm run report -- <runId>/.test(error.stderr ?? ""));
});

test("exec does not wait for a grandchild that holds the output open", async () => {
  const started = Date.now();
  const result = await realExec("sh", ["-c", "sleep 30 & echo done"], { cwd: tmpdir() });
  assert.equal(result.code, 0);
  assert.match(result.stdout, /done/);
  assert.ok(Date.now() - started < 10_000);
});

test("exec lists a running child's process group in the children file and removes it when it ends", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "nightshift-children-")), "children.pids");
  recordChildrenIn(file);
  try {
    const running = realExec("sleep", ["0.3"], { cwd: tmpdir() });
    const listed = readFileSync(file, "utf8").trim().split("\n").map(Number);
    assert.equal(listed.length, 1);
    assert.ok((listed[0] ?? 0) > 0);
    assert.equal((await running).code, 0);
    assert.equal(readFileSync(file, "utf8"), "");
  } finally {
    recordChildrenIn(undefined);
  }
});

test("a restarted crew kills the process groups the dead crew left running before any step", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "nightshift-orphans-"));
  const runDir = join(runsDir, "orphan-run");
  mkdirSync(runDir);
  const past = new Date(Date.now() - MINUTE).toISOString();
  writeFileSync(join(runDir, "run.json"), JSON.stringify({ runId: "orphan-run", startedAt: past, deadline: past }));
  writeFileSync(join(runDir, "events.jsonl"), `${JSON.stringify({ at: past, role: "tirion", kind: "tirion_run", message: "fixing" })}\n`);
  const orphan = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  const died = once(orphan, "exit");
  writeFileSync(join(runDir, "children.pids"), `${orphan.pid}\n999999999\n`);
  const env = { ...process.env, NIGHTSHIFT_RUNS_DIR: runsDir, NIGHTSHIFT_RUN_ID: "orphan-run", NIGHTSHIFT_MODEL: "echo", NIGHTSHIFT_REPORT_TZ: "UTC" };
  try {
    await promisify(execFile)(process.execPath, ["--import", "tsx", "src/main.ts"], { cwd: join(import.meta.dirname, ".."), env });
    assert.deepEqual(await died, [null, "SIGKILL"]);
  } finally {
    orphan.kill("SIGKILL");
  }
  const events = readFileSync(join(runDir, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { kind: string; role: string; data?: { pgids?: number[] } });
  const killed = events.filter((e) => e.kind === "orphans_killed");
  assert.equal(killed.length, 1);
  assert.equal(killed[0]?.role, "shift");
  assert.deepEqual(killed[0]?.data?.pgids, [orphan.pid]);
  const kinds = events.map((e) => e.kind);
  assert.ok(kinds.indexOf("orphans_killed") < kinds.indexOf("shift_end"));
  assert.equal(readFileSync(join(runDir, "children.pids"), "utf8"), "");
  assert.match(readFileSync(join(runDir, "morning-report.md"), "utf8"), /First stopped 1 leftover Tirion\/npm process group\./);
});

test("exec's timeout stops the whole process group", async () => {
  const started = Date.now();
  const result = await realExec("sh", ["-c", "sleep 30 & sleep 30"], { cwd: tmpdir(), timeoutMs: 200 });
  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 10_000);
});
