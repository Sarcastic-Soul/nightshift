import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import type { NightEvent } from "../src/log.js";
import { collectFacts, fallbackOpening, renderReport, reporterBrief } from "../src/report.js";
import { SonarClient } from "../src/sonar.js";

const sonarConfig = { host: "https://sonar.example", token: "t", projectKey: "me_nightshift", gateTimeoutMs: 1000, pollIntervalMs: 10 };

function fakeFetch(answers: Array<{ status: number; body?: unknown }>) {
  const urls: string[] = [];
  const impl = (async (url: URL | string) => {
    urls.push(String(url));
    const answer = answers.shift() ?? { status: 500 };
    return new Response(answer.body === undefined ? "" : JSON.stringify(answer.body), { status: answer.status });
  }) as typeof fetch;
  return { impl, urls };
}

test("SonarClient waits for an analysis, then reports failed conditions", async () => {
  const fetch = fakeFetch([
    { status: 404 },
    { status: 200, body: { projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "new_bugs", actualValue: "2", errorThreshold: "0" }] } } }
  ]);
  const client = new SonarClient(sonarConfig, fetch.impl, async () => {});
  const gate = await client.waitForGate(7);
  assert.equal(gate.status, "ERROR");
  assert.deepEqual(gate.failedConditions, ["new_bugs is 2 (limit 0)"]);
  assert.match(fetch.urls[0] ?? "", /project_status\?projectKey=me_nightshift&pullRequest=7/);
});

test("SonarClient without a token never claims the gate passed", async () => {
  const client = new SonarClient({ ...sonarConfig, token: undefined });
  assert.equal((await client.gate(1)).status, "UNAVAILABLE");
  assert.deepEqual(await client.openIssues(1), []);
});

test("SonarClient maps issues to files and lines", async () => {
  const fetch = fakeFetch([{ status: 200, body: { issues: [{ rule: "ts:S1481", severity: "MINOR", message: "Remove unused x", component: "me_nightshift:sample-app/src/a.ts", line: 4 }] } }]);
  const issues = await new SonarClient(sonarConfig, fetch.impl).openIssues(3);
  assert.deepEqual(issues, [{ rule: "ts:S1481", severity: "MINOR", message: "Remove unused x", file: "sample-app/src/a.ts", line: 4 }]);
});

test("the morning report states crashes, outcomes and problems from the log", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 21, 22, minute)).toISOString();
  const upgrade = { name: "ms", from: "2.1.2", to: "2.1.3", bump: "patch", dev: false, key: "ms@2.1.3", gate: "OK", prUrl: "https://x/pull/4", tirionAttempts: 0, verdict: "ready" };
  const events: NightEvent[] = [
    { at: at(0), role: "shift", kind: "shift_start", message: "start" },
    { at: at(5), role: "scout", kind: "plan", message: "cycle-1: plan", data: { skipped: [{ name: "zod", reason: "major upgrade needs NIGHTSHIFT_ALLOW_MAJOR=1" }] } },
    { at: at(10), role: "verifier", kind: "upgrade_result", message: "ms", data: { ...upgrade, outcome: "committed_locally" } },
    { at: at(12), role: "shift", kind: "crash_detected", message: "crash", data: { lastSignOfLife: at(11) } },
    { at: at(12), role: "upgrader", kind: "resume", message: "upgrade-ms@2.1.3: resuming at step 4 of 6 (tirion-fix)" },
    { at: at(20), role: "verifier", kind: "upgrade_result", message: "ms", data: { ...upgrade, outcome: "pr_waiting" } },
    { at: at(25), role: "upgrader", kind: "gave_up", message: "giving up on left-pad@2.0.0" }
  ];
  const facts = collectFacts("night-test", events, new Date(at(30)));
  assert.equal(facts.upgrades.length, 1, "a replayed upgrade is counted once");
  assert.equal(facts.upgrades[0]?.outcome, "pr_waiting");
  assert.equal(facts.crashes.length, 1);
  const report = renderReport(facts, fallbackOpening(facts));
  assert.match(report, /\| Pull requests waiting for you \| 1 \|/);
  assert.match(report, /Went down after 22:11 UTC, back up at 22:12 UTC/);
  assert.match(report, /resuming at step 4 of 6/);
  assert.match(report, /giving up on left-pad/);
  assert.match(report, /zod: major upgrade/);
});

test("the Reporter is told tests passed even when the SonarQube gate did not run", () => {
  const at = new Date(Date.UTC(2026, 11, 21, 22, 0)).toISOString();
  const upgrade = { name: "chalk", from: "4.1.2", to: "6.0.1", bump: "major", dev: false, key: "chalk@6.0.1", gate: "not run", prUrl: null, tirionAttempts: 1, testsPassed: true, verdict: "publishing is off", outcome: "committed_locally" };
  const facts = collectFacts("night-test", [{ at, role: "verifier", kind: "upgrade_result", message: "chalk", data: upgrade }], new Date(at));
  const brief = reporterBrief(facts);
  assert.match(brief, /"tests":"tests passed"/);
  assert.match(brief, /"sonarQubeGate":"not run, because no pull request was opened/);
  assert.match(renderReport(facts, "hi"), /chalk\*\* 4\.1\.2 → 6\.0\.1 \(major\): .*; tests passed/);
});

test("loadConfig defaults to a safe local run and rejects bad values", () => {
  const config = loadConfig({}, "/repo/app");
  assert.equal(config.modelSpec, "echo");
  assert.equal(config.publish, false);
  assert.equal(config.autoMerge, false);
  assert.equal(config.workDir, "/repo/.work/target");
  assert.equal(config.runsDir, "/repo/runs");
  assert.throws(() => loadConfig({ NIGHTSHIFT_SHIFT_HOURS: "-1" }, "/repo/app"), /positive number/);
  assert.throws(() => loadConfig({ NIGHTSHIFT_PUBLISH: "maybe" }, "/repo/app"), /true\/false/);
});
