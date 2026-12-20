import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { loadConfig } from "../src/config.js";
import type { CrewVoice } from "../src/crew.js";
import type { Exec, ExecResult } from "../src/exec.js";
import { NightLog } from "../src/log.js";
import { NightPipeline, failureSummary } from "../src/pipeline.js";
import { SonarClient } from "../src/sonar.js";
import { TirionWorker } from "../src/tirion.js";

const quietCrew: CrewVoice = { ask: async (_role, _prompt, fallback) => fallback };

/** A fake machine: git, npm and tirion answer from memory; `npm test` fails until Tirion has run. */
function fakeWorld(options: { hangOnFirstTest?: boolean; origin?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "nightshift-test-"));
  const appDir = join(root, "work", "sample-app");
  mkdirSync(appDir, { recursive: true });
  const manifestPath = join(appDir, "package.json");
  writeFileSync(manifestPath, JSON.stringify({ dependencies: { "date-fns": "2.30.0", ms: "2.1.2" } }));
  const calls: string[] = [];
  let tirionRan = false;
  let hang = options.hangOnFirstTest ?? false;
  const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "", timedOut: false });

  const exec: Exec = async (command, args) => {
    const line = `${command} ${args.join(" ")}`;
    calls.push(line);
    if (command === "tirion") {
      tirionRan = true;
      return ok("fixed the import");
    }
    if (command === "git") {
      if (args[0] === "rev-parse") return ok(args[1] === "HEAD" ? "0123456789abcdef\n" : "true\n");
      if (args[0] === "status") return ok(tirionRan ? " M sample-app/src/dates.ts\n M sample-app/package.json\n" : "");
      if (args[0] === "remote" && args[1] === "get-url") return ok(`${options.origin ?? config.repoUrl}\n`);
      return ok();
    }
    if (command === "npm" && args[0] === "outdated") {
      return { code: 1, stdout: JSON.stringify({ "date-fns": { current: "2.30.0", latest: "4.1.0" }, ms: { current: "2.1.2", latest: "2.1.3" } }), stderr: "", timedOut: false };
    }
    if (command === "npm" && args[0] === "install") {
      const [name, version] = [args[1]!.slice(0, args[1]!.lastIndexOf("@")), args[1]!.slice(args[1]!.lastIndexOf("@") + 1)];
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.dependencies[name] = version;
      writeFileSync(manifestPath, JSON.stringify(manifest));
      return ok();
    }
    if (command === "npm" && args[0] === "test") {
      if (hang) {
        hang = false;
        return new Promise<ExecResult>(() => {}); // the plug is pulled here: this step never finishes
      }
      const broken = JSON.parse(readFileSync(manifestPath, "utf8")).dependencies["date-fns"] === "4.1.0" && !tirionRan;
      return broken ? { code: 1, stdout: "TypeError: format is not a function", stderr: "", timedOut: false } : ok("ok 3 tests");
    }
    return ok();
  };

  const config = loadConfig({ NIGHTSHIFT_WORK_DIR: join(root, "work"), NIGHTSHIFT_RUNS_DIR: join(root, "runs") }, join(root, "app"));
  const journal = new InMemoryOmegaDurableTaskJournalStore();
  const log = new NightLog(join(root, "runs", "test-run"), undefined, false);
  const pipeline = () =>
    new NightPipeline({ config, exec, log, crew: quietCrew, tirion: new TirionWorker(config, exec), sonar: new SonarClient(config.sonar), journal, deadline: Date.now() + 3_600_000 });
  return { calls, log, pipeline };
}

test("scout plans patch upgrades before majors", async () => {
  const world = fakeWorld();
  const plan = await world.pipeline().scanCycle(1);
  assert.deepEqual(plan.selected.map((c) => `${c.name}:${c.bump}`), ["ms:patch", "date-fns:major"]);
});

test("a broken upgrade is handed to Tirion and committed once tests pass", async () => {
  const world = fakeWorld();
  const summary = await world.pipeline().upgrade({ name: "date-fns", from: "2.30.0", to: "4.1.0", bump: "major", dev: false });
  assert.equal(summary.outcome, "committed_locally");
  assert.equal(summary.tirionAttempts, 1);
  assert.equal(summary.failure, "TypeError: format is not a function");
  assert.deepEqual(summary.changedFiles, ["sample-app/src/dates.ts"]);
  assert.equal(summary.sonarFixAttempts, 0);
  assert.equal(summary.prNumber, null);
  assert.ok(summary.minutes >= 0 && summary.minutes < 1);
  assert.equal(world.calls.filter((c) => c.startsWith("tirion ")).length, 1);
  assert.ok(world.calls.some((c) => c.startsWith("git commit -m chore(deps): bump date-fns from 2.30.0 to 4.1.0")));
});

test("a clean upgrade records no failure", async () => {
  const world = fakeWorld();
  const summary = await world.pipeline().upgrade({ name: "ms", from: "2.1.2", to: "2.1.3", bump: "patch", dev: false });
  assert.equal(summary.failure, null);
  assert.deepEqual(summary.changedFiles, []);
  assert.equal(summary.tirionAttempts, 0);
});

test("an old clone is pointed back at the configured repository before fetching", async () => {
  const world = fakeWorld({ origin: "/home/me/old-trial-clone" });
  await world.pipeline().scanCycle(1);
  const setUrl = world.calls.indexOf("git remote set-url origin https://github.com/Sarcastic-Soul/nightshift.git");
  assert.ok(setUrl >= 0, "origin must be switched");
  assert.ok(setUrl < world.calls.indexOf("git fetch --prune origin"), "before the fetch");
  const changed = world.log.events().find((e) => e.kind === "origin_changed");
  assert.match(changed?.message ?? "", /pointed at \/home\/me\/old-trial-clone; switched it to https:\/\/github\.com\/Sarcastic-Soul\/nightshift\.git/);
});

test("a clone already on the configured repository keeps its origin", async () => {
  const world = fakeWorld();
  await world.pipeline().scanCycle(1);
  assert.ok(!world.calls.some((c) => c.startsWith("git remote set-url")));
  assert.ok(!world.log.events().some((e) => e.kind === "origin_changed"));
});

test("after the plug is pulled mid-step, the restart resumes without redoing finished steps", async () => {
  const world = fakeWorld({ hangOnFirstTest: true });
  const candidate = { name: "ms", from: "2.1.2", to: "2.1.3", bump: "patch" as const, dev: false };

  // First process: hangs inside step 3 (`npm test`) and is abandoned, like a killed process.
  void world.pipeline().upgrade(candidate);
  await new Promise((done) => setTimeout(done, 50));
  const before = [...world.calls];
  assert.equal(before.filter((c) => c === "npm install ms@2.1.3 --save-exact").length, 1);

  // Second process: same journal, fresh pipeline.
  const summary = await world.pipeline().upgrade(candidate);
  const after = world.calls.slice(before.length);
  assert.equal(summary.outcome, "committed_locally");
  assert.ok(!after.some((c) => c.startsWith("npm install")), "bump must not run again");
  assert.ok(!after.some((c) => c.startsWith("npm ci")), "prepare must not run again");
  assert.equal(after.filter((c) => c === "npm test").length, 1, "the interrupted test step runs once more");
  const resume = world.log.events().find((e) => e.kind === "resume");
  assert.match(resume?.message ?? "", /resuming at step 3 of 6 \(test\)/);
});

test("failureSummary keeps the failing assertion and drops the stack", () => {
  const output = [
    "✔ createReminder works",
    "✖ render lists reminders soonest first (1.2ms)",
    "  TypeError: chalk.bold is not a function",
    "      at render (src/index.js:9:20)",
    "      at Test.runInAsyncScope (node:async_hooks:226:14)"
  ].join("\n");
  assert.equal(failureSummary(output), "✖ render lists reminders soonest first (1.2ms) | TypeError: chalk.bold is not a function");
  assert.equal(failureSummary("weird output"), "weird output");
});

test("a finished upgrade is not repeated on a later cycle", async () => {
  const world = fakeWorld();
  const pipeline = world.pipeline();
  await pipeline.upgrade({ name: "ms", from: "2.1.2", to: "2.1.3", bump: "patch", dev: false });
  const plan = await pipeline.scanCycle(2);
  assert.deepEqual(plan.selected.map((c) => c.name), ["date-fns"]);
  assert.ok(plan.skipped.some((s) => s.name === "ms" && s.reason.startsWith("already handled")));
});
