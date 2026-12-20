import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import type { NightEvent } from "../src/log.js";
import { collectFacts, fallbackOpening, renderReport, reportTimeZone, reporterBrief } from "../src/report.js";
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

// ------------------------------------------------------------------ morning report

/** Times in these tests are UTC; the report is told so, whatever the machine's zone. */
const facts = (events: NightEvent[], runId = "night-test") => collectFacts(runId, events, new Date(0), "UTC");
const report = (events: NightEvent[], opening = "hi") => renderReport(facts(events), opening);
const at = (hour: number, minute: number) => new Date(Date.UTC(2026, 11, 21, hour, minute)).toISOString();
const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), to ? text.indexOf(to, text.indexOf(from)) : undefined);
const ev = (time: string, role: NightEvent["role"], kind: string, message: string, data?: Record<string, unknown>): NightEvent => ({
  at: time,
  role,
  kind,
  message,
  ...(data ? { data } : {})
});

const greenPr = (name: string, n: number) => ({
  name, from: "1.0.0", to: "1.0.1", bump: "patch", dev: false, key: `${name}@1.0.1`, outcome: "pr_waiting", gate: "OK",
  prNumber: n, prUrl: `https://github.com/o/r/pull/${n}`, tirionAttempts: 0, testsPassed: true, verdict: "Ready.",
  failure: null, changedFiles: [], sonarFixAttempts: 0, minutes: 5
});

test("the morning report states crashes, outcomes and problems from the log", () => {
  const upgrade = { name: "ms", from: "2.1.2", to: "2.1.3", bump: "patch", dev: false, key: "ms@2.1.3", gate: "OK", prUrl: "https://x/pull/4", tirionAttempts: 0, verdict: "ready" };
  const events: NightEvent[] = [
    ev(at(22, 0), "shift", "shift_start", "start"),
    ev(at(22, 5), "scout", "plan", "cycle-1: plan", { skipped: [{ name: "zod", reason: "major upgrade needs NIGHTSHIFT_ALLOW_MAJOR=1" }] }),
    ev(at(22, 10), "verifier", "upgrade_result", "ms", { ...upgrade, outcome: "committed_locally" }),
    ev(at(22, 12), "shift", "crash_detected", "crash", { lastSignOfLife: at(22, 11) }),
    ev(at(22, 12), "upgrader", "resume", "upgrade-ms@2.1.3: resuming at step 4 of 6 (tirion-fix)"),
    ev(at(22, 20), "verifier", "upgrade_result", "ms", { ...upgrade, outcome: "pr_waiting" }),
    ev(at(22, 25), "upgrader", "gave_up", "giving up on left-pad@2.0.0")
  ];
  const night = facts(events);
  assert.equal(night.upgrades.length, 1, "a replayed upgrade is counted once");
  assert.equal(night.upgrades[0]?.outcome, "pr_waiting");
  assert.deepEqual(night.interruptions.map((i) => i.kind), ["crash"]);
  const text = renderReport(night, fallbackOpening(night));
  assert.match(text, /\| Pull requests waiting for you \| 1 \|/);
  assert.match(text, /💥 Real crash at 22:11 \(the crew died without stopping\)\. Back at 22:12 after 1 min, resumed ms@2\.1\.3 at step 4 of 6 \(tirion-fix\)\./);
  assert.match(text, /\| Real crashes \| 1 \|\n\| Pull-the-plug drills \| 0 \|/);
  assert.match(text, /giving up on left-pad/);
  assert.match(text, /zod: major upgrade/);
});

test("the Reporter is told tests passed even when the SonarQube gate did not run", () => {
  const upgrade = { name: "chalk", from: "4.1.2", to: "6.0.1", bump: "major", dev: false, key: "chalk@6.0.1", gate: "not run", prUrl: null, tirionAttempts: 1, testsPassed: true, verdict: "publishing is off", outcome: "committed_locally" };
  const night = facts([ev(at(22, 0), "verifier", "upgrade_result", "chalk", upgrade)]);
  const brief = reporterBrief(night);
  assert.match(brief, /"tests":"tests passed"/);
  assert.match(brief, /"sonarQubeGate":"not run, because no pull request was opened/);
  assert.match(brief, /"whatBrokeBeforeTirion":"not recorded in this log"/, "an old log's missing fields are not invented");
  const text = renderReport(night, "hi");
  assert.match(text, /\| \*\*chalk\*\* \| 4\.1\.2 → 6\.0\.1 \| major \| tests passed \| fixed the tests \(1 try\) \| not run \| 📦 committed locally, not published \| — \|/);
  assert.match(text, /- \*\*What broke:\*\* not recorded in this log/);
  assert.match(text, /\| Minutes of upgrade work \(includes waiting for SonarQube\) \| not recorded \|/);
});

/** A realistic night: a clean patch, a major Tirion fixed, one given up, one SonarQube fix, a crash and a resume. */
function busyNight(): NightEvent[] {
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
    ev(at(22, 0), "shift", "shift_start", "night shift night-busy clocks in for 6.5 h"),
    ev(at(22, 1), "scout", "plan", "cycle-1: handing 4 upgrades to the upgrader", { selected: [{}, {}, {}, {}], skipped: [{ name: "zod", reason: "major upgrade needs NIGHTSHIFT_ALLOW_MAJOR=1" }] }),
    ev(at(22, 5), "upgrader", "pr_opened", "opened #11 for ms@2.1.3"),
    ev(at(22, 7), "verifier", "verdict", "#11 ms@2.1.3: gate OK, merged. Merging."),
    ev(at(22, 7), "verifier", "upgrade_result", "ms", ms),
    ev(at(22, 15), "shift", "heartbeat", "on shift, waiting"),
    ev(at(22, 20), "upgrader", "handoff", "tests broke on date-fns@4.1.0; handing the fix to Tirion"),
    ev(at(22, 40), "shift", "crash_detected", "the last shift died", { lastSignOfLife: at(22, 21) }),
    ev(at(22, 40), "shift", "shift_resume", "resuming night-busy"),
    ev(at(22, 40), "upgrader", "resume", "upgrade-date-fns@4.1.0: resuming at step 4 of 6 (tirion-fix); 3 finished steps replay from the journal"),
    ev(at(22, 55), "tirion", "tirion_run", "attempt 1/2 for date-fns@4.1.0: finished"),
    ev(at(23, 0), "upgrader", "pr_opened", "opened #12 for date-fns@4.1.0"),
    ev(at(23, 1), "verifier", "verdict", "#12 date-fns@4.1.0: gate OK, left open."),
    ev(at(23, 1), "verifier", "upgrade_result", "date-fns", dateFns),
    ev(at(23, 5), "upgrader", "handoff", "tests broke on chalk@5.3.0; handing the fix to Tirion"),
    ev(at(23, 15), "tirion", "tirion_run", "attempt 1/2 for chalk@5.3.0: failed (exit 1): usage limit reached"),
    ev(at(23, 20), "verifier", "rejected", "rejected Tirion's change: chalk is no longer at 5.3.0 (package.json says \"4.1.2\")"),
    ev(at(23, 35), "upgrader", "gave_up", "giving up on chalk@5.3.0: tests still fail after 2 Tirion attempt(s): Error [ERR_REQUIRE_ESM]: require() of ES Module"),
    ev(at(23, 35), "verifier", "upgrade_result", "chalk", chalk),
    ev(at(23, 50), "verifier", "handoff", "SonarQube gate failed on #14 (new_code_smells is 2 (limit 0)); handing 2 issues to Tirion"),
    ev(at(23, 58), "verifier", "upgrade_result", "dayjs", dayjs),
    ev(at(23, 59), "reporter", "model_error", "model call failed, using the built-in text instead: tirion exited 1"),
    ev(at(24, 30), "shift", "heartbeat", "on shift, waiting; cycle 2 starts soon"),
    ev(at(24, 45), "shift", "heartbeat", "on shift, waiting; cycle 2 starts soon"),
    ev(at(28, 30), "shift", "shift_end", "shift over after 6.50 h")
  ];
}

test("the morning report opens with facts, then puts what needs the reader first", () => {
  const night = facts(busyNight(), "night-busy");
  const text = renderReport(night, fallbackOpening(night));
  assert.match(
    text,
    /^# 🌙 Night Shift morning report: night-busy, 2026-12-22\n\n_All times are UTC\._\n\n\*\*2 PRs open \(2 green\), 1 merged, 1 upgrade given up \(chalk\), 1 real crash, survived\.\*\*\n\nGood morning!/
  );
  const needs = between(text, "## ☕ Needs you this morning", "## 😬");
  assert.match(needs, /🏳️ Gave up on chalk 4\.1\.2 → 5\.3\.0 \(major\): tests still fail after 2 Tirion attempt\(s\)\. What failed is under "What broke"\./);
  assert.doesNotMatch(needs, /ERR_REQUIRE_ESM/, "the long failure text lives under What broke only");
  assert.match(needs, /🚫 23:20 rejected Tirion's change: chalk is no longer at 5\.3\.0/);
  assert.match(needs, /✅ \*\*Ready for review:\*\* 2 PRs with a green gate: \[#12\]\(https:\/\/github\.com\/Sarcastic-Soul\/nightshift\/pull\/12\) date-fns, \[#14\]\([^)]*\) dayjs$/m);
  assert.ok(needs.indexOf("Gave up") < needs.indexOf("Ready for review"), "problems come before the green pull requests");
  assert.doesNotMatch(needs, /ms 2\.1\.2/, "a merged upgrade needs nobody");
});

test("the morning report counts fixes, gates, tests and minutes, and tables every upgrade", () => {
  const text = report(busyNight());
  assert.match(text, /\| Shift \| 22:00 → 04:30 \(6\.5 h\) \|/);
  assert.match(text, /\| Pull requests waiting for you \| 2 \|/);
  assert.match(text, /\| Tests passed first time \| 2 \|\n\| Tests passed only after Tirion fixed code \| 1 \|\n\| Tests still failing \| 1 \|/);
  assert.match(text, /\| Tirion fixes that worked \| 2 \|/);
  assert.match(text, /\| Tirion fixes that failed \| 1 \|/);
  assert.match(text, /\| SonarQube gates passed \| 3 \|/);
  assert.match(text, /\| Gates failed first, then fixed by Tirion \| 1 \|/);
  assert.match(text, /\| SonarQube gates failed \| 0 \|/);
  assert.match(text, /\| SonarQube gate not run or no verdict \| 1 \|/);
  assert.match(text, /\| Minutes of upgrade work \(includes waiting for SonarQube\) \| 102 \|/);
  assert.match(text, /\| \*\*date-fns\*\* \| 2\.30\.0 → 4\.1\.0 \| major \| tests passed \| fixed the tests \(1 try\) \| passed \| open, gate passed \| \[#12\]\(https:\/\/github\.com\/Sarcastic-Soul\/nightshift\/pull\/12\) \|/);
  assert.match(text, /\| \*\*chalk\*\* \| 4\.1\.2 → 5\.3\.0 \| major \| tests failed \| could not fix the tests \(2 tries\) \| not run \| 🏳️ gave up \| — \|/);
  assert.match(text, /\| \*\*dayjs\*\* .* \| 1 SonarQube fix\(es\) \| passed \| open, gate passed \|/);
  assert.match(text, /zod: major upgrade needs NIGHTSHIFT_ALLOW_MAJOR=1/);
});

test("the morning report says what broke, what Tirion changed and how often it tried", () => {
  const broke = between(report(busyNight()), "## 🔧 What broke", "## 🕰️");
  assert.match(
    broke,
    /### date-fns 2\.30\.0 → 4\.1\.0: open, gate passed\n\n- \*\*What broke:\*\* `✖ formats dates \| TypeError: format is not a function`\n- \*\*What Tirion changed:\*\* for the tests: `sample-app\/src\/dates\.ts`\n- \*\*Attempts:\*\* 1 for the tests, 0 for SonarQube/
  );
  assert.match(broke, /### chalk[^#]*What Tirion changed:\*\* for the tests: nothing kept, the tests still failed[^#]*tests failed/);
  assert.match(broke, /### dayjs[^#]*What broke:\*\* nothing, the tests passed straight away/);
  assert.match(broke, /### dayjs[^#]*What SonarQube flagged:\*\* new_code_smells is 2 \(limit 0\)/);
  assert.match(broke, /### dayjs[^#]*What Tirion changed:\*\* files changed for SonarQube fixes: not recorded[^#]*0 for the tests, 1 for SonarQube/);
  assert.match(broke, /### dayjs[\s\S]*the SonarQube gate failed first and passed after Tirion's fix/);
  assert.doesNotMatch(broke, /### ms/, "a clean upgrade needed no fix");
});

test("the morning report names the files Tirion changed for SonarQube when the log has them", () => {
  const upgrade = { ...greenPr("dayjs", 3), sonarFixAttempts: 1, sonarChangedFiles: ["src/when.ts"] };
  const broke = between(report([ev(at(22, 0), "verifier", "upgrade_result", "dayjs", upgrade)]), "## 🔧", "## 🕰️");
  assert.match(broke, /What Tirion changed:\*\* for SonarQube: `src\/when\.ts`/);
  assert.doesNotMatch(broke, /package manifest/);
});

test("the morning report tells the night hour by hour, crashes included", () => {
  const text = report(busyNight());
  const hours = between(text, "## 🕰️ The night, hour by hour", "## 🌘");
  assert.deepEqual(hours.match(/^### .*$/gm), ["### 22:00", "### 23:00", "### 00:00", "### 04:00"]);
  assert.match(hours, /- 22:00 🌙 Shift: night shift night-busy clocks in/);
  assert.match(hours, /- 22:40 💥 Shift: back up after a real crash \(last sign of life 22:21\)/);
  assert.match(hours, /- 22:40 ↩️ Upgrader: upgrade-date-fns@4\.1\.0: resuming at step 4 of 6/);
  assert.doesNotMatch(hours, /resuming night-busy/, "the resume right after a crash is not repeated");
  assert.doesNotMatch(hours, /22:15 💤/, "a heartbeat hides in a busy hour");
  assert.match(hours, /- 00:30 💤 Shift: on shift, waiting/);
  assert.doesNotMatch(hours, /00:45/, "one sign of life per quiet hour is enough");
  assert.match(hours, /- 04:30 ☀️ Shift: shift over/);
  assert.match(hours, /- 23:35 🏳️ Upgrader: giving up on chalk@5\.3\.0: tests still fail after 2 Tirion attempt\(s\)\n/);
  const wrong = between(text, "## 😬 What went wrong", "## 📊");
  assert.match(wrong, /23:15 Tirion: attempt 1\/2 for chalk@5\.3\.0: failed \(exit 1\): usage limit reached/);
  assert.match(wrong, /23:50 Verifier: SonarQube gate failed on #14 \(new_code_smells is 2 \(limit 0\)\)\. Fixed: after Tirion's change the gate passed/);
  assert.match(wrong, /23:59 Reporter: model call failed/);
  assert.match(wrong, /22:40 Shift: a real crash \(not a drill\)/);
  assert.match(text, /\[night\.log\]\(night\.log\) · \[events\.jsonl\]\(events\.jsonl\) · \[journal\.jsonl\]\(journal\.jsonl\) · \[supervisor\.log\]\(supervisor\.log\)/);
});

test("a pull-the-plug drill is not counted as a crash", () => {
  const events = [
    ev(at(22, 0), "shift", "shift_start", "start"),
    ev(at(0, 32), "shift", "plug_drill", "pulling the plug on purpose: SIGKILL to the crew's process group 48213 after 150 min"),
    ev(at(0, 33), "shift", "crash_detected", "the last shift died without stopping", { lastSignOfLife: at(0, 32) }),
    ev(at(0, 33), "shift", "shift_resume", "resuming"),
    ev(at(0, 33), "upgrader", "resume", "upgrade-cron-parser@5.10.7: resuming at step 2 of 6 (bump); 1 finished steps replay from the journal"),
    ev(at(1, 33), "shift", "crash_detected", "the last shift died without stopping", { lastSignOfLife: at(1, 30) }),
    ev(at(1, 33), "upgrader", "resume", "upgrade-dotenv@18.0.10: resuming at step 4 of 6 (tirion-fix)"),
    ev(at(4, 30), "shift", "shift_end", "over")
  ];
  const night = facts(events);
  assert.deepEqual(night.interruptions.map((i) => i.kind), ["drill", "crash"]);
  const text = renderReport(night, fallbackOpening(night));
  assert.match(text, /\*\*No upgrades tonight, 1 drill and 1 real crash, all survived\.\*\*/);
  assert.match(text, /\| Real crashes \| 1 \|\n\| Pull-the-plug drills \| 1 \|/);
  const interruptions = between(text, "## ⏯️ Interruptions", "## 📦");
  assert.match(interruptions, /- 🔌 Pull-the-plug drill at 00:32 \(SIGKILL to the crew's process group 48213 after 150 min\)\. Back at 00:33 after 1 min, resumed cron-parser@5\.10\.7 at step 2 of 6 \(bump\)\./);
  assert.match(interruptions, /- 💥 Real crash at 01:30 \(the crew died without stopping\)\. Back at 01:33 after 3 min, resumed dotenv@18\.0\.10 at step 4 of 6 \(tirion-fix\)\./);
  assert.equal(interruptions.match(/^- /gm)?.length, 2, "one drill is one line");
  assert.match(fallbackOpening(night), /survived 1 pull-the-plug drill\. It crashed for real once/);
  const brief = reporterBrief(night);
  assert.match(brief, /"realCrashes":\["💥 Real crash at 01:30/);
  assert.match(brief, /"pullThePlugDrills":\["🔌 Pull-the-plug drill at 00:32/);
  const wrong = between(text, "## 😬", "## 📊");
  assert.doesNotMatch(wrong, /00:3\d/, "a drill is not something that went wrong");
});

test("leftover Tirion/npm process groups killed after a drill show in the timeline and the drill's interruption", () => {
  const events = [
    ev(at(22, 0), "shift", "shift_start", "start"),
    ev(at(0, 32), "shift", "plug_drill", "pulling the plug on purpose: SIGKILL to the crew's process group 48213 after 150 min"),
    ev(at(0, 33), "shift", "crash_detected", "the last shift died without stopping", { lastSignOfLife: at(0, 32) }),
    ev(at(0, 33), "shift", "shift_resume", "resuming"),
    ev(at(0, 33), "shift", "orphans_killed", "stopped 1 leftover Tirion/npm process group(s) the last shift left running (48300)", { pgids: [48300] }),
    ev(at(0, 34), "upgrader", "resume", "upgrade-dotenv@18.0.10: resuming at step 4 of 6 (tirion-fix)"),
    ev(at(4, 30), "shift", "shift_end", "over")
  ];
  const text = report(events);
  const interruptions = between(text, "## ⏯️ Interruptions", "## 📦");
  assert.match(interruptions, /- 🔌 Pull-the-plug drill at 00:32 .* resumed dotenv@18\.0\.10 at step 4 of 6 \(tirion-fix\)\. First stopped 1 leftover Tirion\/npm process group\./);
  assert.match(between(text, "## 🕰️", "---"), /- 00:33 🧹 Shift: stopped 1 leftover Tirion\/npm process group\(s\) the last shift left running \(48300\)/);
});

test("a clean stop that was resumed is an interruption with its downtime", () => {
  const events = [
    ev(at(22, 0), "shift", "shift_start", "start"),
    ev(at(22, 50), "shift", "stopped", "stopped by SIGTERM; run `npm run night` again to resume v1"),
    ev(at(23, 30), "shift", "shift_resume", "resuming v1"),
    ev(at(23, 31), "upgrader", "resume", "upgrade-ms@2.1.3: resuming at step 3 of 6 (test)"),
    ev(at(4, 30), "shift", "shift_end", "over")
  ];
  const text = report(events);
  assert.match(text, /- ⏹️ Clean stop at 22:50 \(stopped by SIGTERM\)\. Back at 23:30 after 40 min, resumed ms@2\.1\.3 at step 3 of 6 \(test\)\./);
  assert.match(text, /1 clean stop, resumed\./);
  assert.match(text, /\| Clean stops \| 1 \|/);
  assert.doesNotMatch(text, /ran straight through/);
});

test("a stop that was never resumed ends the report at the last event and says the shift did not finish", () => {
  const upgrade = greenPr("escape-html", 1);
  const events = [
    ev("2026-12-20T07:21:10.191Z", "shift", "shift_start", "night shift trial-3 clocks in for 0.5 h (until 2026-12-20T07:51:10.191Z)"),
    ev("2026-12-20T07:22:23.000Z", "verifier", "upgrade_result", "escape-html", upgrade),
    ev("2026-12-20T07:29:44.000Z", "shift", "stopped", "stopped by SIGINT; run `npm run night` again to resume trial-3")
  ];
  const night = collectFacts("trial-3", events, new Date("2026-12-24T09:00:00Z"), "UTC");
  assert.equal(night.endedAt, "2026-12-20T07:29:44.000Z", "re-rendering days later does not stretch the shift");
  assert.equal(night.finished, false);
  const text = renderReport(night, fallbackOpening(night));
  assert.match(text, /^# 🌙 Night Shift morning report: trial-3, 2026-12-20/);
  assert.match(text, /\| Shift \| 07:21 → 07:29 \(0\.1 h, did not finish\) \|/);
  assert.match(text, /1 clean stop, never resumed, the shift did not finish \(the log ends at 07:29\)\./);
  assert.match(text, /- ⏹️ Clean stop at 07:29 \(stopped by SIGINT\)\. Never resumed\./);
  assert.match(between(text, "## 😬", "## 📊"), /07:29 Shift: stopped by SIGINT and never resumed/);
  assert.match(text, /clocks in for 0\.5 h \(until 07:51\)/, "timestamps inside messages are shown as report times");
});

test("a pull request whose gate failed or timed out is a problem, not a green PR", () => {
  const failed = { ...greenPr("@scope/pkg", 4), gate: "ERROR", sonarFixAttempts: 2, verdict: "Not merging #4: SonarQube gate is ERROR" };
  const pending = { ...greenPr("uuid", 20), gate: "PENDING", verdict: "Not merging #20: SonarQube gate is PENDING (no verdict after 20 min)" };
  const events = [
    ev(at(22, 0), "verifier", "upgrade_result", "a", greenPr("ms", 1)),
    ev(at(22, 20), "verifier", "verdict", "#4 @scope/pkg@1.0.1: gate ERROR, left open. Not merging #4"),
    ev(at(22, 20), "verifier", "upgrade_result", "b", failed),
    ev(at(23, 0), "verifier", "verdict", "#20 uuid@1.0.1: gate PENDING, left open. Not merging #20"),
    ev(at(23, 0), "verifier", "upgrade_result", "c", pending)
  ];
  const text = report(events);
  const needs = between(text, "## ☕", "## 😬");
  assert.match(needs, /^- ⚠️ \*\*Do not merge yet:\*\* \[#4\]\([^)]*\) @scope\/pkg 1\.0\.0 → 1\.0\.1 \(patch\), SonarQube gate FAILED after 2 SonarQube fix attempts by Tirion$/m);
  assert.match(needs, /^- ⚠️ \*\*Do not merge yet:\*\* \[#20\]\([^)]*\) uuid 1\.0\.0 → 1\.0\.1 \(patch\), SonarQube gate not verified \(no verdict in time\)$/m);
  assert.match(needs, /Ready for review:\*\* 1 PR with a green gate: \[#1\]\([^)]*\) ms$/m);
  assert.match(text, /\*\*3 PRs open \(1 green, 1 gate FAILED: #4, 1 gate not verified: #20\), /);
  assert.match(text, /\| \*\*@scope\/pkg\*\* .* \| FAILED \| ❌ open, gate FAILED \|/);
  assert.match(text, /\| \*\*uuid\*\* .* \| ⚠️ open, gate not verified \|/);
  assert.match(text, /\| \*\*ms\*\* .* \| open, gate passed \|/);
  assert.match(text, /### @scope\/pkg[\s\S]*the SonarQube gate is FAILED after 2 SonarQube fix attempts by Tirion/);
});

test("repeated problems are grouped, and a package's repeated error is one line in Needs you", () => {
  const scan = (n: number) => ev(at(22 + n, 31), "scout", "error", `cycle ${n} scan failed; trying again next cycle: npm outdated failed (exit 1): npm ERR! network`);
  const events = [
    ev(at(22, 0), "shift", "shift_start", "start"),
    ev(at(22, 50), "upgrader", "error", "left-pad@1.3.0 stopped on an error; it will be retried next cycle: gh pr create gave no pull request URL"),
    ev(at(22, 52), "upgrader", "error", "left-pad@1.3.0 stopped on an error; it will be retried next cycle: gh pr create gave no pull request URL"),
    ev(at(23, 10), "upgrader", "error", "bump failed: npm install exited 1", { key: "chalk@6.0.1" }),
    ...[1, 2, 3, 4, 5].map(scan)
  ];
  const text = report(events);
  const wrong = between(text, "## 😬", "## 📊");
  assert.match(wrong, /^- ×5 Scout: cycle 1 scan failed; .* \(first 23:31, last 03:31\)$/m);
  assert.match(wrong, /^- ×2 Upgrader: left-pad@1\.3\.0 stopped on an error; .* \(first 22:50, last 22:52\)$/m);
  assert.equal(wrong.match(/^- /gm)?.length, 3);
  assert.ok(wrong.indexOf("left-pad") < wrong.indexOf("Scout"), "ordered by first time");
  const needs = between(text, "## ☕", "## 😬");
  assert.match(needs, /^- ⚠️ left-pad@1\.3\.0 stopped on an error \(2 times\): gh pr create gave no pull request URL$/m);
  assert.match(needs, /^- ⚠️ chalk@6\.0\.1 stopped on an error: npm install exited 1$/m);
  assert.match(between(text, "## 🌘", "---"), /- left-pad@1\.3\.0: stopped on an error, gh pr create gave no pull request URL/);
});

test("packages a cycle's limit left out are one line in Left for another night", () => {
  const skipped = ["a", "b", "c"].map((name) => ({ name, reason: "over this cycle's limit; next cycle" }));
  const text = report([ev(at(22, 0), "scout", "plan", "cycle-1: plan", { selected: [], skipped: [...skipped, { name: "zod", reason: "cannot compare versions 3 and next" }] })]);
  const left = between(text, "## 🌘", "---");
  assert.match(left, /^- 3 packages not reached tonight: a, b, c$/m);
  assert.match(left, /^- zod: cannot compare versions 3 and next$/m);
  assert.doesNotMatch(left, /next cycle/);
});

/** A long night like `gen.py` writes: 13 cycles of four green PRs each, with incidents spread through the middle. */
function longNight(): NightEvent[] {
  const handoff = (t: (offset: number) => string, pkg: string) => [
    ev(t(3), "upgrader", "handoff", `tests broke on ${pkg}; handing the fix to Tirion`),
    ev(t(8), "tirion", "tirion_run", `attempt 1/2 for ${pkg}: finished`)
  ];
  const incidents: Record<number, (t: (offset: number) => string) => NightEvent[]> = {
    3: (t) => handoff(t, "commander@15.1.0"),
    6: (t) => [
      ev(t(1), "shift", "plug_drill", "pulling the plug on purpose: SIGKILL after 150 min"),
      ev(t(2), "shift", "crash_detected", "the last shift died", { lastSignOfLife: t(1) }),
      ...handoff(t, "date-fns@4.4.0")
    ],
    7: (t) => [ev(t(12), "verifier", "verdict", "#99 broken@1.0.0: gate ERROR, left open. Not merging #99")],
    9: (t) => [ev(t(4), "upgrader", "error", "bump failed: npm install exited 1", { key: "debug@4.4.3" })],
    11: (t) => handoff(t, "marked@18.4.2")
  };
  const events: NightEvent[] = [ev(at(22, 0), "shift", "shift_start", "start")];
  let n = 0;
  for (let cycle = 1; cycle <= 13; cycle++) {
    const t = (offset: number) => at(22, (cycle - 1) * 30 + offset);
    events.push(ev(t(0), "scout", "plan", `cycle-${cycle}: handing 4 upgrades to the upgrader`, { selected: [{}, {}, {}, {}], skipped: [] }));
    events.push(...(incidents[cycle]?.(t) ?? []));
    for (const offset of [5, 10, 15, 20]) {
      n++;
      events.push(ev(t(offset), "upgrader", "pr_opened", `opened #${n}`), ev(t(offset + 2), "verifier", "verdict", `#${n} p${n}@1.0.1: gate OK, left open.`));
      events.push(ev(t(offset + 2), "verifier", "upgrade_result", "x", greenPr(`p${n}`, n)));
    }
    events.push(ev(t(25), "shift", "heartbeat", "on shift, waiting"));
  }
  events.push(ev(at(28, 30), "shift", "shift_end", "over"));
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

test("a long night's timeline keeps the incidents from the middle and folds routine cycles", () => {
  const hours = between(report(longNight()), "## 🕰️", "## 🌘");
  const lines = hours.match(/^- .*$/gm) ?? [];
  assert.ok(lines.length <= 45, `about 40 lines, got ${lines.length}`);
  assert.match(hours, /- 00:31 🔌 Shift: pulling the plug on purpose/);
  assert.match(hours, /- 00:32 🔌 Shift: back up after the drill/);
  assert.match(hours, /- 00:33 🤝 Upgrader: tests broke on date-fns/);
  assert.match(hours, /- 00:38 🔧 Tirion: attempt 1\/2 for date-fns/);
  assert.match(hours, /- 01:12 ⚖️ Verifier: #99 broken@1\.0\.0: gate ERROR, left open/);
  assert.match(hours, /- 02:04 ⚠️ Upgrader: bump failed: npm install exited 1/);
  assert.match(hours, /- 03:08 🔧 Tirion: attempt 1\/2 for marked/);
  assert.match(hours, /- 22:00 🔁 cycle 1: 4 upgrades, all 4 PRs green/);
  assert.match(hours, /- 04:00 🔁 cycle 13: 4 upgrades, all 4 PRs green/);
  assert.doesNotMatch(hours, /opened #/, "routine events go first");
  assert.match(hours, /- 04:30 ☀️ Shift: over/);
  assert.match(hours, /### 00:00\n\n(?:- .*\n)*- _… \d+ routine events left out this hour_/, "the gap marker sits in the hour it belongs to");
});

test("an upgrade that failed or has an unknown outcome is a problem, never a success", () => {
  const failed = { ...greenPr("ms", 1), outcome: "failed", gate: "not run", prUrl: null, prNumber: null, verdict: "git push exited 128: auth failed" };
  const odd = { ...greenPr("debug", 2), outcome: "teleported", gate: "not run", prUrl: null, prNumber: null, verdict: "?" };
  const night = facts([ev(at(22, 0), "verifier", "upgrade_result", "ms", failed), ev(at(22, 5), "verifier", "upgrade_result", "debug", odd)]);
  const text = renderReport(night, fallbackOpening(night));
  assert.match(text, /\*\*2 upgrades failed \(ms, debug\), /);
  assert.match(between(text, "## ☕", "## 😬"), /- ❌ ms 1\.0\.0 → 1\.0\.1 \(patch\) failed \(stopped by an unexpected error\): git push exited 128: auth failed/);
  assert.match(between(text, "## ☕", "## 😬"), /- ❌ debug .* ended with an unknown outcome "teleported"/);
  assert.match(between(text, "## 😬", "## 📊"), /22:00 Verifier: ms@1\.0\.1 failed \(stopped by an unexpected error\): git push exited 128/);
  assert.match(text, /\| Failed \(stopped by an error\) \| 2 \|/);
  assert.match(text, /\| \*\*ms\*\* .* \| ❌ failed \(stopped by an unexpected error\) \| — \|/);
  assert.match(text, /### ms 1\.0\.0 → 1\.0\.1: ❌ failed[^#]*What broke:\*\* the upgrade stopped on an unexpected error: `git push exited 128: auth failed`/);
  assert.doesNotMatch(text, /Nothing! No pull request waits/);
});

test("Tirion being unavailable is reported as a wait, grouped", () => {
  const events = [
    ev(at(22, 0), "shift", "shift_start", "start"),
    ev(at(22, 10), "tirion", "tirion_unavailable", "Tirion could not run (usage limit reached); waiting 15 min before trying again"),
    ev(at(22, 25), "tirion", "tirion_unavailable", "Tirion could not run (usage limit reached); waiting 30 min before trying again"),
    ev(at(23, 0), "shift", "shift_end", "over")
  ];
  const night = facts(events);
  const text = renderReport(night, "hi");
  assert.match(text, /Tirion unavailable 2 times\./);
  assert.match(text, /\| Times Tirion was unavailable \(the crew waited\) \| 2 \|/);
  assert.match(between(text, "## 😬", "## 📊"), /- ×2 Tirion: Tirion could not run \(usage limit reached\); waiting 15 min before trying again \(first 22:10, last 22:25\)/);
  assert.match(between(text, "## 🕰️", "---"), /- 22:10 ⏳ Tirion: Tirion could not run/);
  assert.match(reporterBrief(night), /"tirionUnavailable":2/);
});

test("report times follow NIGHTSHIFT_REPORT_TZ, and the zone is named once", () => {
  assert.equal(reportTimeZone({ NIGHTSHIFT_REPORT_TZ: "Asia/Kolkata" }), "Asia/Kolkata");
  assert.equal(reportTimeZone({ NIGHTSHIFT_REPORT_TZ: "Not/AZone" }), "UTC");
  const text = renderReport(collectFacts("tz", busyNight(), new Date(0), "Asia/Kolkata"), "hi");
  assert.match(text, /^# 🌙 Night Shift morning report: tz, 2026-12-22\n\n_All times are Asia\/Kolkata time \(UTC\+5:30\)\._/);
  assert.match(text, /\| Shift \| 03:30 → 10:00 \(6\.5 h\) \|/);
});

test("a quiet night says nothing needs the reader", () => {
  const text = report([ev(at(22, 0), "shift", "shift_start", "start")]);
  assert.match(text, /## ☕ Needs you this morning\n\nNothing! No pull request waits for you/);
  assert.match(text, /Nothing was upgraded tonight\./);
  assert.match(text, /Nothing broke tonight/);
  assert.match(text, /None\. The crew ran straight through/);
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
