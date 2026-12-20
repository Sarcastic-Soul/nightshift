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
  assert.match(brief, /"whatBrokeBeforeTirion":"not recorded in this log"/, "an old log's missing fields are not invented");
  const report = renderReport(facts, "hi");
  assert.match(report, /\| \*\*chalk\*\* \| 4\.1\.2 → 6\.0\.1 \| major \| tests passed \| fixed the tests \(1 try\) \| not run \| 📦 committed locally, not published \| — \|/);
  assert.match(report, /- \*\*What broke:\*\* not recorded in this log/);
  assert.match(report, /\| Minutes of upgrade work \| not recorded \|/);
});

/** A realistic night: a clean patch, a major Tirion fixed, one given up, one SonarQube fix, a crash and a resume. */
function busyNight(): NightEvent[] {
  const at = (hour: number, minute: number) => new Date(Date.UTC(2026, 11, 21, hour, minute)).toISOString();
  const base = { dev: false, sonarFixAttempts: 0, changedFiles: [] as string[], failure: null as string | null };
  const pr = (n: number) => ({ prNumber: n, prUrl: `https://github.com/Sarcastic-Soul/nightshift/pull/${n}` });
  const ms = { ...base, ...pr(11), name: "ms", from: "2.1.2", to: "2.1.3", bump: "patch", key: "ms@2.1.3", outcome: "merged", gate: "OK", tirionAttempts: 0, testsPassed: true, verdict: "Merging.", minutes: 6 };
  const dateFns = {
    ...base,
    ...pr(12),
    name: "date-fns", from: "2.30.0", to: "4.1.0", bump: "major", key: "date-fns@4.1.0", outcome: "pr_waiting", gate: "OK",
    tirionAttempts: 1, testsPassed: true, verdict: "Ready for a human to approve.", minutes: 41,
    failure: "✖ formats dates | TypeError: format is not a function", changedFiles: ["sample-app/src/dates.ts"]
  };
  const chalk = {
    ...base,
    prNumber: null, prUrl: null, name: "chalk", from: "4.1.2", to: "5.3.0", bump: "major", key: "chalk@5.3.0", outcome: "gave_up", gate: "not run",
    tirionAttempts: 2, testsPassed: false, minutes: 30, failure: "Error [ERR_REQUIRE_ESM]: require() of ES Module",
    verdict: "tests still fail after 2 Tirion attempt(s): Error [ERR_REQUIRE_ESM]"
  };
  const dayjs = { ...base, ...pr(14), name: "dayjs", from: "1.11.10", to: "1.11.13", bump: "patch", key: "dayjs@1.11.13", outcome: "pr_waiting", gate: "OK", tirionAttempts: 0, testsPassed: true, sonarFixAttempts: 1, verdict: "Ready.", minutes: 25 };
  return [
    { at: at(22, 0), role: "shift", kind: "shift_start", message: "night shift night-busy clocks in for 6.5 h" },
    { at: at(22, 1), role: "scout", kind: "plan", message: "cycle-1: handing 4 upgrades to the upgrader", data: { selected: [{}, {}, {}, {}], skipped: [{ name: "zod", reason: "major upgrade needs NIGHTSHIFT_ALLOW_MAJOR=1" }] } },
    { at: at(22, 5), role: "upgrader", kind: "pr_opened", message: "opened #11 for ms@2.1.3" },
    { at: at(22, 7), role: "verifier", kind: "verdict", message: "#11 ms@2.1.3: gate OK, merged. Merging." },
    { at: at(22, 7), role: "verifier", kind: "upgrade_result", message: "ms", data: ms },
    { at: at(22, 15), role: "shift", kind: "heartbeat", message: "on shift, waiting" },
    { at: at(22, 20), role: "upgrader", kind: "handoff", message: "tests broke on date-fns@4.1.0; handing the fix to Tirion" },
    { at: at(22, 40), role: "shift", kind: "crash_detected", message: "the last shift died", data: { lastSignOfLife: at(22, 21) } },
    { at: at(22, 40), role: "shift", kind: "shift_resume", message: "resuming night-busy" },
    { at: at(22, 40), role: "upgrader", kind: "resume", message: "upgrade-date-fns@4.1.0: resuming at step 4 of 6 (tirion-fix); 3 finished steps replay from the journal" },
    { at: at(22, 55), role: "tirion", kind: "tirion_run", message: "attempt 1/2 for date-fns@4.1.0: finished" },
    { at: at(23, 0), role: "upgrader", kind: "pr_opened", message: "opened #12 for date-fns@4.1.0" },
    { at: at(23, 1), role: "verifier", kind: "verdict", message: "#12 date-fns@4.1.0: gate OK, left open." },
    { at: at(23, 1), role: "verifier", kind: "upgrade_result", message: "date-fns", data: dateFns },
    { at: at(23, 5), role: "upgrader", kind: "handoff", message: "tests broke on chalk@5.3.0; handing the fix to Tirion" },
    { at: at(23, 15), role: "tirion", kind: "tirion_run", message: "attempt 1/2 for chalk@5.3.0: failed (exit 1): usage limit reached" },
    { at: at(23, 20), role: "verifier", kind: "rejected", message: "rejected Tirion's change: chalk is no longer at 5.3.0 (package.json says \"4.1.2\")" },
    { at: at(23, 35), role: "upgrader", kind: "gave_up", message: "giving up on chalk@5.3.0: tests still fail" },
    { at: at(23, 35), role: "verifier", kind: "upgrade_result", message: "chalk", data: chalk },
    { at: at(23, 50), role: "verifier", kind: "handoff", message: "SonarQube gate failed on #14 (new_code_smells is 2 (limit 0)); handing 2 issues to Tirion" },
    { at: at(23, 58), role: "verifier", kind: "upgrade_result", message: "dayjs", data: dayjs },
    { at: at(23, 59), role: "reporter", kind: "model_error", message: "model call failed, using the built-in text instead: tirion exited 1" },
    { at: at(24, 30), role: "shift", kind: "heartbeat", message: "on shift, waiting; cycle 2 starts soon" },
    { at: at(24, 45), role: "shift", kind: "heartbeat", message: "on shift, waiting; cycle 2 starts soon" },
    { at: at(28, 30), role: "shift", kind: "shift_end", message: "shift over after 6.50 h" }
  ] as NightEvent[];
}

test("the morning report puts what needs the reader first", () => {
  const facts = collectFacts("night-busy", busyNight(), new Date());
  const report = renderReport(facts, fallbackOpening(facts));
  assert.match(report, /^# 🌙 Night Shift morning report: night-busy, 2026-12-21\n\nGood morning!/);
  const needs = report.slice(report.indexOf("## ☕ Needs you this morning"), report.indexOf("## 📊"));
  assert.match(needs, /Review and approve \[#12\]\(https:\/\/github\.com\/Sarcastic-Soul\/nightshift\/pull\/12\): date-fns 2\.30\.0 → 4\.1\.0 \(major\), SonarQube gate ✅ passed/);
  assert.match(needs, /\[#14\].*dayjs/);
  assert.match(needs, /Gave up on chalk 4\.1\.2 → 5\.3\.0 \(major\): tests still fail after 2 Tirion attempt\(s\)/);
  assert.match(needs, /🚫 23:20 UTC rejected Tirion's change: chalk is no longer at 5\.3\.0/);
  assert.doesNotMatch(needs, /ms 2\.1\.2/, "a merged upgrade needs nobody");
});

test("the morning report counts fixes, gates and minutes, and tables every upgrade", () => {
  const report = renderReport(collectFacts("night-busy", busyNight(), new Date()), "hi");
  assert.match(report, /\| Shift \| 22:00 UTC → 04:30 UTC \(6\.5 h\) \|/);
  assert.match(report, /\| Pull requests waiting for you \| 2 \|/);
  assert.match(report, /\| Tirion fixes that worked \| 2 \|/);
  assert.match(report, /\| Tirion fixes that failed \| 1 \|/);
  assert.match(report, /\| SonarQube gates passed \| 3 \|/);
  assert.match(report, /\| SonarQube gates failed \| 0 \|/);
  assert.match(report, /\| SonarQube gate not run or no verdict \| 1 \|/);
  assert.match(report, /\| Minutes of upgrade work \| 102 \|/);
  assert.match(report, /\| \*\*date-fns\*\* \| 2\.30\.0 → 4\.1\.0 \| major \| tests passed \| fixed the tests \(1 try\) \| ✅ passed \| 🟡 waiting for your approval \| \[#12\]\(https:\/\/github\.com\/Sarcastic-Soul\/nightshift\/pull\/12\) \|/);
  assert.match(report, /\| \*\*chalk\*\* \| 4\.1\.2 → 5\.3\.0 \| major \| tests failed \| could not fix the tests \(2 tries\) \| not run \| 🏳️ gave up \| — \|/);
  assert.match(report, /\| \*\*dayjs\*\* .* \| 1 SonarQube fix\(es\) \| ✅ passed \|/);
  assert.match(report, /zod: major upgrade needs NIGHTSHIFT_ALLOW_MAJOR=1/);
});

test("the morning report says what broke, what Tirion changed and how often it tried", () => {
  const report = renderReport(collectFacts("night-busy", busyNight(), new Date()), "hi");
  const broke = report.slice(report.indexOf("## 🔧 What broke"), report.indexOf("## 🕰️"));
  assert.match(broke, /### 🟡 date-fns 2\.30\.0 → 4\.1\.0\n\n- \*\*What broke:\*\* `✖ formats dates \| TypeError: format is not a function`\n- \*\*What Tirion changed:\*\* `sample-app\/src\/dates\.ts`\n- \*\*Attempts:\*\* 1 for the tests, 0 for SonarQube/);
  assert.match(broke, /### 🏳️ chalk[^#]*What Tirion changed:\*\* nothing kept, the tests still failed[^#]*tests failed/);
  assert.match(broke, /### 🟡 dayjs[^#]*What broke:\*\* nothing, the tests passed straight away[^#]*0 for the tests, 1 for SonarQube/);
  assert.doesNotMatch(broke, /### ✅ ms/, "a clean upgrade needed no fix");
});

test("the morning report tells the night hour by hour, crashes included", () => {
  const report = renderReport(collectFacts("night-busy", busyNight(), new Date()), "hi");
  const hours = report.slice(report.indexOf("## 🕰️ The night, hour by hour"), report.indexOf("## 💥"));
  assert.deepEqual(hours.match(/^### .*$/gm), ["### 22:00 UTC", "### 23:00 UTC", "### 00:00 UTC", "### 04:00 UTC"]);
  assert.match(hours, /- 22:00 🌙 Shift: night shift night-busy clocks in/);
  assert.match(hours, /- 22:40 💥 Shift: the last shift died/);
  assert.match(hours, /- 22:40 ↩️ Upgrader: upgrade-date-fns@4\.1\.0: resuming at step 4 of 6/);
  assert.doesNotMatch(hours, /resuming night-busy/, "the resume right after a crash is not repeated");
  assert.doesNotMatch(hours, /22:15 💤/, "a heartbeat hides in a busy hour");
  assert.match(hours, /- 00:30 💤 Shift: on shift, waiting/);
  assert.doesNotMatch(hours, /00:45/, "one sign of life per quiet hour is enough");
  assert.match(hours, /- 04:30 ☀️ Shift: shift over/);
  const wrong = report.slice(report.indexOf("## 😬 What went wrong"));
  assert.match(wrong, /23:15 UTC Tirion: attempt 1\/2 for chalk@5\.3\.0: failed \(exit 1\): usage limit reached/);
  assert.match(wrong, /23:59 UTC Reporter: model call failed/);
  assert.match(report, /Went down after 22:21 UTC, back up at 22:40 UTC/);
  assert.match(report, /\[night\.log\]\(night\.log\) · \[events\.jsonl\]\(events\.jsonl\) · \[journal\.jsonl\]\(journal\.jsonl\) · \[supervisor\.log\]\(supervisor\.log\)/);
});

test("a quiet night says nothing needs the reader", () => {
  const at = new Date(Date.UTC(2026, 11, 21, 22, 0)).toISOString();
  const report = renderReport(collectFacts("night-quiet", [{ at, role: "shift", kind: "shift_start", message: "start" }], new Date(at)), "hi");
  assert.match(report, /## ☕ Needs you this morning\n\nNothing! No pull request waits for you/);
  assert.match(report, /Nothing was upgraded tonight\./);
  assert.match(report, /Nothing broke tonight/);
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
