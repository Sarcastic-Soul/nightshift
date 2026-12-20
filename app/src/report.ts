import type { NightEvent } from "./log.js";
import type { UpgradeSummary } from "./pipeline.js";

type Recorded = "name" | "from" | "to" | "bump" | "key" | "gate" | "prUrl" | "tirionAttempts" | "verdict";
type LaterFields = "dev" | "testsPassed" | "failure" | "changedFiles" | "sonarFixAttempts" | "prNumber" | "minutes";

/** An upgrade as the log recorded it. Logs written before a field existed lack it, so those are optional. */
export type LoggedUpgrade = Pick<UpgradeSummary, Recorded> &
  Partial<Pick<UpgradeSummary, LaterFields>> & {
    /** `merged`, `pr_waiting`, `committed_locally`, `gave_up` or `failed`; any other value is reported as a problem. */
    readonly outcome: string;
    /** Files Tirion changed while fixing SonarQube issues (newer logs only). */
    readonly sonarChangedFiles?: readonly string[];
  };

export type Moment = { readonly at: string; readonly text: string };

/** A time the crew went down: a deliberate drill, a real crash or a clean stop (Ctrl+C, SIGTERM). */
export type Interruption = {
  readonly kind: "drill" | "crash" | "stop";
  /** When it went down (for a crash: the last sign of life). */
  readonly at: string;
  readonly why: string;
  backAt?: string;
  /** Where the work picked up, e.g. "cron-parser@5.10.7 at step 2 of 6 (bump)". */
  resumedAt?: string;
  /** Process groups (Tirion, npm, git) the dead crew left running, killed before work resumed. */
  orphansKilled?: number;
};

/** A package that stopped on an error and has no later result. */
export type PackageError = { readonly key: string; readonly count: number; readonly reason: string; readonly lastAt: string };

export type TimelineEntry = {
  readonly at: string;
  readonly icon: string;
  readonly text: string;
  /** 1: an incident, always shown. 2: a folded cycle. 3: routine work. 4: a sign of life, shown only in an otherwise empty hour. */
  readonly rank: 1 | 2 | 3 | 4;
  readonly kind: string;
  readonly cycle?: string;
  /** For a plan: how many upgrades it selected. */
  readonly planned?: number;
  /** How many log events this line stands for (a folded cycle stands for several). */
  readonly events?: number;
};

export type ReportFacts = {
  readonly runId: string;
  /** IANA time zone the report's times are shown in. */
  readonly timeZone: string;
  readonly startedAt: string;
  /** `shift_end`, or the last event when the shift did not finish. */
  readonly endedAt: string;
  readonly finished: boolean;
  readonly hours: number;
  readonly cycles: number;
  readonly upgrades: LoggedUpgrade[];
  readonly interruptions: Interruption[];
  readonly rejections: Moment[];
  readonly problems: Moment[];
  readonly packageErrors: PackageError[];
  /** SonarQube conditions that failed on a pull request before Tirion's first fix. */
  readonly gateFailures: { readonly pr: number; readonly conditions: string }[];
  readonly tirionRuns: number;
  readonly tirionUnavailable: number;
  /** Packages left because a cycle's limit was reached. */
  readonly notReached: string[];
  /** Packages skipped for another reason. */
  readonly skipped: { readonly name: string; readonly reason: string }[];
  readonly timeline: TimelineEntry[];
};

const TIMELINE_ICONS: Readonly<Record<string, string>> = {
  shift_start: "🌙",
  shift_resume: "▶️",
  plan: "🔭",
  origin_changed: "🔀",
  handoff: "🤝",
  tirion_run: "🔧",
  tirion_unavailable: "⏳",
  pr_opened: "📬",
  verdict: "⚖️",
  gave_up: "🏳️",
  rejected: "🚫",
  error: "⚠️",
  model_error: "🗣️",
  crash_detected: "💥",
  plug_drill: "🔌",
  resume: "↩️",
  orphans_killed: "🧹",
  stopped: "⏹️",
  heartbeat: "💤",
  shift_end: "☀️"
};

/** Outcomes that are not a failure in themselves. Anything else (`failed`, or a value this code does not know) is a problem. */
const KNOWN_OUTCOMES = new Set(["merged", "pr_waiting", "committed_locally", "gave_up"]);
const MAX_TIMELINE_LINES = 40;
const MAX_PROBLEM_LINES = 12;
const FAILED_RUN = /: (failed \(exit|timed out)/;
const GATE_NOT_OK = /: gate (?!OK\b)/;
const GATE_HANDOFF = /^SonarQube gate failed on #(\d+)/;
const NOT_REACHED = "over this cycle's limit";

// ------------------------------------------------------------------ facts

export function reportTimeZone(env: NodeJS.ProcessEnv = process.env): string {
  const wanted = env.NIGHTSHIFT_REPORT_TZ?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: wanted });
    return wanted;
  } catch {
    return "UTC";
  }
}

/**
 * Collects the facts the report states. Only events in the log count: nothing is made up.
 * `now` only stands in for the times of an empty log.
 */
export function collectFacts(runId: string, events: readonly NightEvent[], now: Date, timeZone = reportTimeZone()): ReportFacts {
  // The log is append-only, so its order is the order things happened (even if the clock jumped).
  const ordered = events;
  const startedAt = ordered.find((e) => e.kind === "shift_start")?.at ?? ordered[0]?.at ?? now.toISOString();
  const end = ordered.filter((e) => e.kind === "shift_end").at(-1);
  const endedAt = end?.at ?? ordered.at(-1)?.at ?? now.toISOString();
  const results = upgradeResults(ordered);
  const upgrades = [...results.values()].map((result) => result.upgrade);
  const { interruptions, drillRestarts, unresumedStops } = interruptionsOf(ordered);
  const incidents = { drillRestarts, unresumedStops, timeZone };
  const skips = skipsOf(ordered, results);
  return {
    runId,
    timeZone,
    startedAt,
    endedAt,
    finished: end !== undefined,
    hours: Math.max(0, (Date.parse(endedAt) - Date.parse(startedAt)) / 3_600_000),
    cycles: new Set(ordered.filter((e) => e.kind === "plan").map(cycleOf)).size,
    upgrades,
    interruptions,
    rejections: ordered.filter((e) => e.kind === "rejected").map((e) => ({ at: e.at, text: e.message })),
    problems: ordered.flatMap((e) => problemOf(e, upgrades, incidents)),
    packageErrors: packageErrorsOf(ordered, results),
    gateFailures: gateFailuresOf(ordered),
    tirionRuns: ordered.filter((e) => e.kind === "tirion_run").length,
    tirionUnavailable: ordered.filter((e) => e.kind === "tirion_unavailable").length,
    notReached: skips.filter((s) => s.reason.startsWith(NOT_REACHED)).map((s) => s.name),
    skipped: skips.filter((s) => !s.reason.startsWith(NOT_REACHED)),
    timeline: timelineOf(ordered, incidents)
  };
}

/** Which crash and stop events are not what they seem: a drill's restart, or a stop the crew never came back from. */
type Incidents = { readonly drillRestarts: ReadonlySet<NightEvent>; readonly unresumedStops: ReadonlySet<NightEvent>; readonly timeZone: string };

function cycleOf(event: NightEvent): string {
  return event.message.split(":")[0] ?? event.message;
}

type Result = { readonly upgrade: LoggedUpgrade; readonly at: string };

/** The latest result per upgrade: a replayed upgrade is counted once. */
function upgradeResults(events: readonly NightEvent[]): Map<string, Result> {
  const latest = new Map<string, Result>();
  for (const event of events) {
    if (event.kind === "upgrade_result" && event.data) {
      const upgrade = event.data as unknown as LoggedUpgrade;
      latest.set(upgrade.key, { upgrade, at: event.at });
    }
  }
  return latest;
}

function skipsOf(events: readonly NightEvent[], results: ReadonlyMap<string, Result>): { name: string; reason: string }[] {
  const skipped = new Map<string, string>();
  for (const event of events) {
    const list = event.kind === "plan" ? event.data?.skipped : undefined;
    if (!Array.isArray(list)) continue;
    for (const skip of list as { name: string; reason: string }[]) {
      if (skip.reason.startsWith("already handled")) skipped.delete(skip.name);
      else skipped.set(skip.name, skip.reason);
    }
  }
  for (const key of results.keys()) skipped.delete(key.slice(0, key.lastIndexOf("@")));
  return [...skipped.entries()].map(([name, reason]) => ({ name, reason }));
}

function interruptionsOf(events: readonly NightEvent[]): { interruptions: Interruption[]; drillRestarts: Set<NightEvent>; unresumedStops: Set<NightEvent> } {
  const interruptions: Interruption[] = [];
  const drillRestarts = new Set<NightEvent>();
  const stops = new Map<Interruption, NightEvent>();
  for (const event of events) {
    const open = interruptions.at(-1);
    if (event.kind === "plug_drill") interruptions.push({ kind: "drill", at: event.at, why: afterFirst(event.message, ": ") });
    if (event.kind === "stopped") {
      const stop: Interruption = { kind: "stop", at: event.at, why: oneLine(event.message.split(";")[0] ?? "", 120) };
      interruptions.push(stop);
      stops.set(stop, event);
    }
    if (event.kind === "crash_detected") {
      if (open && isDrillRestart(open, event)) {
        open.backAt = event.at;
        drillRestarts.add(event);
      } else {
        interruptions.push({ kind: "crash", at: lastSignOfLife(event), why: "the crew died without stopping", backAt: event.at });
      }
    }
    if (event.kind === "shift_resume" && open && open.backAt === undefined) open.backAt = event.at;
    if (event.kind === "resume" && open?.backAt !== undefined && open.resumedAt === undefined) open.resumedAt = resumePoint(event.message);
    if (event.kind === "orphans_killed" && open) open.orphansKilled = (open.orphansKilled ?? 0) + orphanCount(event);
  }
  const unresumedStops = new Set([...stops].filter(([stop]) => stop.backAt === undefined).map(([, event]) => event));
  return { interruptions, drillRestarts, unresumedStops };
}

/** `scripts/night.sh` kills the crew for a drill; the restart then logs `crash_detected`. That restart is the drill, not a crash. */
function isDrillRestart(open: Interruption, crash: NightEvent): boolean {
  if (open.kind !== "drill" || open.backAt !== undefined) return false;
  return Date.parse(lastSignOfLife(crash)) <= Date.parse(open.at) + 60_000;
}

function lastSignOfLife(crash: NightEvent): string {
  const last = crash.data?.lastSignOfLife;
  return typeof last === "string" ? last : crash.at;
}

/** Logs without the `pgids` list still killed at least one group. */
function orphanCount(event: NightEvent): number {
  const pgids = event.data?.pgids;
  return Array.isArray(pgids) && pgids.length > 0 ? pgids.length : 1;
}

function resumePoint(message: string): string {
  const match = /^(?:upgrade-)?(\S+): resuming at (step \d+ of \d+(?: \([^)]*\))?)/.exec(message);
  return match ? `${match[1]} at ${match[2]}` : oneLine(message, 120);
}

function problemOf(event: NightEvent, upgrades: readonly LoggedUpgrade[], incidents: Incidents): Moment[] {
  const text = problemText(event, upgrades, incidents);
  return text === undefined ? [] : [{ at: event.at, text: localTimes(`${roleName(event.role)}: ${text}`, incidents.timeZone) }];
}

function problemText(event: NightEvent, upgrades: readonly LoggedUpgrade[], incidents: Incidents): string | undefined {
  switch (event.kind) {
    case "crash_detected":
      return incidents.drillRestarts.has(event) ? undefined : `a real crash (not a drill); last sign of life ${lastSignOfLife(event)}, see Interruptions`;
    case "stopped":
      return incidents.unresumedStops.has(event) ? `${oneLine(event.message.split(";")[0] ?? "", 120)} and never resumed` : undefined;
    case "error":
    case "model_error":
    case "rejected":
    case "tirion_unavailable":
      return oneLine(event.message, 200);
    case "gave_up":
      // The full failure is under "What broke"; it is not repeated here.
      return beforeDetail(event.message, 2);
    case "tirion_run":
      return FAILED_RUN.test(event.message) ? oneLine(event.message, 200) : undefined;
    case "verdict":
      return GATE_NOT_OK.test(event.message) ? firstSentence(event.message) : undefined;
    case "handoff":
      return gateHandoffText(event.message, upgrades);
    case "upgrade_result":
      return unexpectedOutcomeText(event.data);
    default:
      return undefined;
  }
}

function gateHandoffText(message: string, upgrades: readonly LoggedUpgrade[]): string | undefined {
  const pr = GATE_HANDOFF.exec(message)?.[1];
  if (pr === undefined) return undefined;
  const what = oneLine(message.replace(/; handing .*$/s, ""), 200);
  const upgrade = upgrades.find((u) => prNumberOf(u) === Number(pr));
  if (upgrade === undefined) return what;
  return upgrade.gate === "OK" ? `${what}. Fixed: after Tirion's change the gate passed` : `${what}. Still failing after Tirion's fixes`;
}

function unexpectedOutcomeText(data: Record<string, unknown> | undefined): string | undefined {
  const outcome = data?.outcome;
  if (typeof outcome !== "string" || KNOWN_OUTCOMES.has(outcome)) return undefined;
  return `${String(data?.key ?? "an upgrade")} ${outcomeWord(outcome)}: ${oneLine(String(data?.verdict ?? "no reason recorded"), 200)}`;
}

function packageErrorsOf(events: readonly NightEvent[], results: ReadonlyMap<string, Result>): PackageError[] {
  const byKey = new Map<string, PackageError>();
  for (const event of events) {
    const key = event.kind === "error" ? packageKeyOf(event) : undefined;
    if (key === undefined) continue;
    const count = (byKey.get(key)?.count ?? 0) + 1;
    byKey.set(key, { key, count, reason: oneLine(afterFirst(event.message, ": "), 160), lastAt: event.at });
  }
  // An error followed by a result for the same upgrade was dealt with; the result tells the rest.
  return [...byKey.values()].filter((error) => {
    const result = results.get(error.key);
    return result === undefined || Date.parse(result.at) < Date.parse(error.lastAt);
  });
}

function packageKeyOf(event: NightEvent): string | undefined {
  const key = event.data?.key;
  if (typeof key === "string") return key;
  // Same as /^(\S+@\S+) stopped/ without the backtracking: a token with an "@" that is neither first nor last.
  const token = /^(\S+) stopped on an error/.exec(event.message)?.[1];
  return token?.slice(1, -1).includes("@") ? token : undefined;
}

function gateFailuresOf(events: readonly NightEvent[]): { pr: number; conditions: string }[] {
  const failures = new Map<number, string>();
  for (const event of events) {
    const pr = event.kind === "handoff" ? GATE_HANDOFF.exec(event.message)?.[1] : undefined;
    if (pr === undefined || failures.has(Number(pr))) continue;
    const conditions = event.message.replace(GATE_HANDOFF, "").replace(/; handing .*$/s, "").trim().replace(/^\((.*)\)$/s, "$1");
    failures.set(Number(pr), oneLine(conditions, 240));
  }
  return [...failures.entries()].map(([pr, conditions]) => ({ pr, conditions }));
}

function timelineOf(events: readonly NightEvent[], incidents: Incidents): TimelineEntry[] {
  let cycle: string | undefined;
  return events.flatMap((event, index) => {
    if (event.kind === "plan") cycle = cycleOf(event);
    const icon = TIMELINE_ICONS[event.kind];
    // A resume right after a detected crash says the same thing twice.
    if (icon === undefined || (event.kind === "shift_resume" && events[index - 1]?.kind === "crash_detected")) return [];
    const drill = incidents.drillRestarts.has(event);
    const planned = Array.isArray(event.data?.selected) ? event.data.selected.length : undefined;
    return [
      {
        at: event.at,
        icon: drill ? "🔌" : icon,
        text: localTimes(`${roleName(event.role)}: ${timelineText(event, drill)}`, incidents.timeZone),
        rank: rankOf(event, planned),
        kind: event.kind,
        // The shift's own start and end belong to no cycle, so they never stop the last cycle from folding.
        cycle: event.kind.startsWith("shift_") ? undefined : cycle,
        planned
      }
    ];
  });
}

/** Long text (test failures, the Verifier's prose) belongs to other sections; the timeline keeps the gist. */
function timelineText(event: NightEvent, drillRestart: boolean): string {
  if (drillRestart) return "back up after the drill, restarting from the journal";
  if (event.kind === "crash_detected") return `back up after a real crash (last sign of life ${lastSignOfLife(event)}), restarting from the journal`;
  if (event.kind === "gave_up") return beforeDetail(event.message, 2);
  if (event.kind === "verdict") return firstSentence(event.message);
  return oneLine(event.message, 160);
}

function rankOf(event: NightEvent, planned: number | undefined): TimelineEntry["rank"] {
  switch (event.kind) {
    case "heartbeat":
      return 4;
    case "plan":
      return planned === 0 ? 4 : 3;
    case "pr_opened":
      return 3;
    case "verdict":
      return GATE_NOT_OK.test(event.message) ? 1 : 3;
    case "origin_changed":
      return 2;
    default:
      return 1;
  }
}

// ------------------------------------------------------------------ rendering

export function renderReport(facts: ReportFacts, opening: string): string {
  const left = leftOver(facts);
  return [
    `# 🌙 Night Shift morning report: ${facts.runId}, ${dayOf(facts.endedAt, facts.timeZone)}`,
    "",
    `_All times are ${zoneLabel(facts.timeZone, facts.endedAt)}._`,
    "",
    `**${headline(facts)}**`,
    "",
    opening,
    "",
    ...section("☕ Needs you this morning", needsYou(facts)),
    ...section("😬 What went wrong", whatWentWrong(facts)),
    ...section("📊 The night in numbers", numbers(facts)),
    ...section("⏯️ Interruptions", interruptionLines(facts)),
    ...section("📦 Upgrades", upgradeTable(facts.upgrades)),
    ...section("🔧 What broke and how it was fixed", whatBroke(facts)),
    ...section("🕰️ The night, hour by hour", timeline(facts)),
    ...(left.length > 0 ? section("🌘 Left for another night", left) : []),
    "---",
    "",
    "📜 Everything above comes from this run's logs, in the same folder: " +
      "[night.log](night.log) · [events.jsonl](events.jsonl) · [journal.jsonl](journal.jsonl) · " +
      "[supervisor.log](supervisor.log) (written when the shift runs under `scripts/night.sh`).",
    ""
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");
}

function section(title: string, body: string[]): string[] {
  return [`## ${title}`, "", ...body, ""];
}

function listOr(lines: string[], empty: string): string[] {
  return lines.length > 0 ? lines : [empty];
}

/** One sentence of facts, before the Reporter's prose: the reader knows the night from it alone. */
export function headline(facts: ReportFacts): string {
  const parts = [...upgradeHeadline(facts.upgrades), ...interruptionHeadline(facts.interruptions)];
  if (facts.tirionUnavailable > 0) parts.push(`Tirion unavailable ${times(facts.tirionUnavailable)}`);
  if (!facts.finished) parts.push(`the shift did not finish (the log ends at ${hm(facts.endedAt, facts.timeZone)})`);
  const sentence = parts.join(", ");
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

function upgradeHeadline(upgrades: readonly LoggedUpgrade[]): string[] {
  if (upgrades.length === 0) return ["no upgrades tonight"];
  const parts: string[] = [];
  const open = upgrades.filter((u) => u.outcome === "pr_waiting");
  if (open.length > 0) parts.push(`${count(open.length, "PR")} open (${prBreakdown(open)})`);
  const named = (list: readonly LoggedUpgrade[], what: string) => (list.length > 0 ? [`${count(list.length, "upgrade")} ${what} (${list.map((u) => u.name).join(", ")})`] : []);
  const merged = upgrades.filter((u) => u.outcome === "merged").length;
  if (merged > 0) parts.push(`${merged} merged`);
  parts.push(...named(upgrades.filter((u) => u.outcome === "committed_locally"), "committed locally only"));
  parts.push(...named(upgrades.filter((u) => u.outcome === "gave_up"), "given up"));
  parts.push(...named(upgrades.filter((u) => !KNOWN_OUTCOMES.has(u.outcome)), "failed"));
  return parts;
}

function prBreakdown(open: readonly LoggedUpgrade[]): string {
  const failed = open.filter((u) => u.gate === "ERROR");
  const unverified = open.filter((u) => u.gate !== "OK" && u.gate !== "ERROR");
  const parts = [`${open.length - failed.length - unverified.length} green`];
  if (failed.length > 0) parts.push(`${failed.length} gate FAILED: ${prRefs(failed)}`);
  if (unverified.length > 0) parts.push(`${unverified.length} gate not verified: ${prRefs(unverified)}`);
  return parts.join(", ");
}

function interruptionHeadline(interruptions: readonly Interruption[]): string[] {
  if (interruptions.length === 0) return [];
  const tally = (kind: Interruption["kind"], noun: string, plural: string) => {
    const n = interruptions.filter((i) => i.kind === kind).length;
    return n > 0 ? [count(n, noun, plural)] : [];
  };
  const what = [...tally("drill", "drill", "drills"), ...tally("crash", "real crash", "real crashes"), ...tally("stop", "clean stop", "clean stops")];
  return [`${joinAnd(what)}, ${survival(interruptions)}`];
}

function survival(interruptions: readonly Interruption[]): string {
  const lost = interruptions.filter((i) => i.backAt === undefined).length;
  if (lost > 0) return interruptions.length === 1 ? "never resumed" : `${lost} never resumed`;
  const verb = interruptions.every((i) => i.kind === "stop") ? "resumed" : "survived";
  return interruptions.length === 1 ? verb : `all ${verb}`;
}

function needsYou(facts: ReportFacts): string[] {
  const zone = facts.timeZone;
  const urgent = [
    ...facts.upgrades
      .filter((u) => u.outcome === "pr_waiting" && u.gate !== "OK")
      .map((u) => `- ⚠️ **Do not merge yet:** ${prLink(u)} ${what(u)}, SonarQube gate ${gateWords(u.gate)}${sonarTried(u)}`),
    ...facts.upgrades.filter((u) => !KNOWN_OUTCOMES.has(u.outcome)).map((u) => `- ❌ ${what(u)} ${outcomeWord(u.outcome)}: ${oneLine(u.verdict, 160)}`),
    ...facts.upgrades
      .filter((u) => u.outcome === "gave_up")
      .map((u) => `- 🏳️ Gave up on ${what(u)}: ${beforeDetail(u.verdict, 1)}. What failed is under "What broke".`),
    ...facts.rejections.map((r) => `- 🚫 ${hm(r.at, zone)} ${oneLine(r.text, 200)}`),
    ...facts.packageErrors.map((e) => `- ⚠️ ${e.key} stopped on an error${repeats(e.count)}: ${e.reason}`)
  ];
  const green = facts.upgrades.filter((u) => u.outcome === "pr_waiting" && u.gate === "OK");
  const local = facts.upgrades.filter((u) => u.outcome === "committed_locally");
  const routine = [
    ...(green.length > 0 ? [`- ✅ **Ready for review:** ${count(green.length, "PR")} with a green gate: ${green.map(prWithName).join(", ")}`] : []),
    ...(local.length > 0 ? [`- 📦 Committed on local branches only, nothing pushed: ${local.map(what).join(", ")}`] : [])
  ];
  return listOr([...urgent, ...routine], "Nothing! No pull request waits for you, nothing was given up or rejected. Enjoy the coffee. ☕");
}

function repeats(n: number): string {
  return n > 1 ? ` (${times(n)})` : "";
}

function prWithName(u: LoggedUpgrade): string {
  return `${prLink(u)} ${u.name}`;
}

function sonarTried(u: LoggedUpgrade): string {
  const fixes = u.sonarFixAttempts ?? 0;
  return fixes > 0 ? ` after ${count(fixes, "SonarQube fix attempt")} by Tirion` : "";
}

type ProblemGroup = { readonly text: string; readonly first: string; readonly last: string; readonly count: number };

/** Repeats (same text once digits are ignored) become one line, in order of their first time. */
function groupProblems(problems: readonly Moment[]): ProblemGroup[] {
  const groups = new Map<string, ProblemGroup>();
  for (const problem of problems) {
    const key = problem.text.replace(/\d+/g, "#");
    const group = groups.get(key);
    groups.set(key, group ? { ...group, last: problem.at, count: group.count + 1 } : { text: problem.text, first: problem.at, last: problem.at, count: 1 });
  }
  return [...groups.values()];
}

function problemLine(group: ProblemGroup, zone: string): string {
  if (group.count === 1) return `${hm(group.first, zone)} ${group.text}`;
  return `×${group.count} ${group.text} (first ${hm(group.first, zone)}, last ${hm(group.last, zone)})`;
}

function whatWentWrong(facts: ReportFacts): string[] {
  const groups = groupProblems(facts.problems);
  const lines = groups.slice(0, MAX_PROBLEM_LINES).map((group) => `- ${problemLine(group, facts.timeZone)}`);
  if (groups.length > MAX_PROBLEM_LINES) lines.push(`- … and ${groups.length - MAX_PROBLEM_LINES} more in [night.log](night.log)`);
  return listOr(lines, "Nothing worth mentioning. 🎉");
}

function numbers(facts: ReportFacts): string[] {
  const { upgrades, timeZone } = facts;
  const outcomes = (outcome: string) => upgrades.filter((u) => u.outcome === outcome).length;
  const gates = (status: string) => upgrades.filter((u) => u.gate === status).length;
  const interruptions = (kind: Interruption["kind"]) => facts.interruptions.filter((i) => i.kind === kind).length;
  const tests = testsTally(upgrades);
  const fixes = tirionFixes(upgrades);
  const minutes = upgrades.flatMap((u) => (u.minutes === undefined ? [] : [u.minutes]));
  const unfinished = facts.finished ? "" : ", did not finish";
  return [
    `| | |`,
    `|---|---|`,
    `| Shift | ${hm(facts.startedAt, timeZone)} → ${hm(facts.endedAt, timeZone)} (${facts.hours.toFixed(1)} h${unfinished}) |`,
    `| Scan cycles | ${facts.cycles} |`,
    `| Upgrades tried | ${upgrades.length} |`,
    `| Upgrades merged | ${outcomes("merged")} |`,
    `| Pull requests waiting for you | ${outcomes("pr_waiting")} |`,
    `| Committed locally only | ${outcomes("committed_locally")} |`,
    `| Gave up | ${outcomes("gave_up")} |`,
    ...optionalRow("Failed (stopped by an error)", upgrades.filter((u) => !KNOWN_OUTCOMES.has(u.outcome)).length),
    `| Tests passed first time | ${tests.firstTime} |`,
    `| Tests passed only after Tirion fixed code | ${tests.afterTirion} |`,
    ...optionalRow("Tests still failing", tests.failing),
    ...optionalRow("Tests not recorded", tests.unknown),
    `| Tirion runs | ${facts.tirionRuns} |`,
    `| Tirion fixes that worked | ${fixes.worked} |`,
    `| Tirion fixes that failed | ${fixes.failed} |`,
    ...optionalRow("Times Tirion was unavailable (the crew waited)", facts.tirionUnavailable),
    `| SonarQube gates passed | ${gates("OK")} |`,
    `| Gates failed first, then fixed by Tirion | ${upgrades.filter(gateFixedByTirion).length} |`,
    `| SonarQube gates failed | ${gates("ERROR")} |`,
    ...optionalRow("SonarQube gate not run or no verdict", upgrades.length - gates("OK") - gates("ERROR")),
    `| Minutes of upgrade work (includes waiting for SonarQube) | ${minutes.length > 0 ? Math.round(minutes.reduce((a, b) => a + b, 0)) : "not recorded"} |`,
    `| Real crashes | ${interruptions("crash")} |`,
    `| Pull-the-plug drills | ${interruptions("drill")} |`,
    `| Clean stops | ${interruptions("stop")} |`
  ];
}

function optionalRow(label: string, value: number): string[] {
  return value > 0 ? [`| ${label} | ${value} |`] : [];
}

function testsTally(upgrades: readonly LoggedUpgrade[]): { firstTime: number; afterTirion: number; failing: number; unknown: number } {
  const tally = { firstTime: 0, afterTirion: 0, failing: 0, unknown: 0 };
  for (const u of upgrades) {
    if (u.testsPassed === undefined) tally.unknown++;
    else if (!u.testsPassed) tally.failing++;
    else if (u.tirionAttempts > 0) tally.afterTirion++;
    else tally.firstTime++;
  }
  return tally;
}

/** One fix job per upgrade and kind: a test fix worked if the tests passed; a SonarQube fix worked if the gate ended OK. */
function tirionFixes(upgrades: readonly LoggedUpgrade[]): { worked: number; failed: number } {
  let worked = 0;
  let failed = 0;
  for (const u of upgrades) {
    if (u.tirionAttempts > 0) {
      if (u.testsPassed ?? u.outcome !== "gave_up") worked++;
      else failed++;
    }
    if ((u.sonarFixAttempts ?? 0) > 0) {
      if (u.gate === "OK") worked++;
      else failed++;
    }
  }
  return { worked, failed };
}

function gateFixedByTirion(u: LoggedUpgrade): boolean {
  return (u.sonarFixAttempts ?? 0) > 0 && u.gate === "OK";
}

const INTERRUPTION_LABELS: Record<Interruption["kind"], string> = {
  drill: "🔌 Pull-the-plug drill",
  crash: "💥 Real crash",
  stop: "⏹️ Clean stop"
};

function interruptionLines(facts: ReportFacts): string[] {
  return listOr(
    facts.interruptions.map((i) => `- ${interruptionText(i, facts.timeZone)}`),
    "None. The crew ran straight through: no drill, no crash, no stop."
  );
}

function interruptionText(i: Interruption, zone: string): string {
  const down = `${INTERRUPTION_LABELS[i.kind]} at ${hm(i.at, zone)} (${i.why}).`;
  if (i.backAt === undefined) return `${down} Never resumed.`;
  const where = i.resumedAt === undefined ? "" : `, resumed ${i.resumedAt}`;
  const orphans = i.orphansKilled === undefined ? "" : ` First stopped ${count(i.orphansKilled, "leftover Tirion/npm process group")}.`;
  return `${down} Back at ${hm(i.backAt, zone)} after ${downtime(i.at, i.backAt)}${where}.${orphans}`;
}

function downtime(from: string, to: string): string {
  const minutes = Math.round((Date.parse(to) - Date.parse(from)) / 60_000);
  if (Number.isNaN(minutes)) return "an unknown time";
  return minutes < 1 ? "less than a minute" : `${minutes} min`;
}

function upgradeTable(upgrades: readonly LoggedUpgrade[]): string[] {
  if (upgrades.length === 0) return ["Nothing was upgraded tonight."];
  return [
    "| Package | From → to | Bump | Tests | Tirion | SonarQube gate | Outcome | PR |",
    "|---|---|---|---|---|---|---|---|",
    ...upgrades.map((u) => {
      const cells = [`**${u.name}**`, `${u.from} → ${u.to}`, u.bump, testsText(u.testsPassed), tirionText(u), gateWords(u.gate), outcomeLabel(u), prLink(u)];
      return `| ${cells.map((cell) => oneLine(cell, 200).replaceAll("|", "\\|")).join(" | ")} |`;
    })
  ];
}

function whatBroke(facts: ReportFacts): string[] {
  const touched = facts.upgrades.filter((u) => u.tirionAttempts > 0 || (u.sonarFixAttempts ?? 0) > 0 || !KNOWN_OUTCOMES.has(u.outcome));
  if (touched.length === 0) return ["Nothing broke tonight, so Tirion had no code to fix. 😴"];
  return touched.flatMap((u) => fixStory(u, facts.gateFailures.find((f) => f.pr === prNumberOf(u))?.conditions));
}

function fixStory(u: LoggedUpgrade, gateConditions: string | undefined): string[] {
  const sonar = u.sonarFixAttempts ?? 0;
  const attempts = [`${u.tirionAttempts} for the tests`];
  if (u.sonarFixAttempts !== undefined) attempts.push(`${u.sonarFixAttempts} for SonarQube`);
  return [
    `### ${u.name} ${u.from} → ${u.to}: ${outcomeLabel(u)}`,
    "",
    `- **What broke:** ${failureText(u)}`,
    ...(sonar > 0 ? [`- **What SonarQube flagged:** ${gateConditions ?? "not recorded in this log"}`] : []),
    `- **What Tirion changed:** ${changedText(u)}`,
    `- **Attempts:** ${attempts.join(", ")}`,
    `- **Result:** ${outcomeSentence(u)}; ${testsText(u.testsPassed)}`,
    ""
  ];
}

type Gap = { readonly at: string; skipped: number };
type CycleFold = { readonly at: string; readonly cycle: string; events: number; planned: number; prs: number; green: number };

/** Incidents always show; routine cycles fold into one line and routine events go first when the night is too long. */
function timeline(facts: ReportFacts): string[] {
  const visible = withoutBusyHourNoise(facts.timeline, facts.timeZone);
  if (visible.length === 0) return ["The log has no events yet."];
  const lines = visible.length > MAX_TIMELINE_LINES ? foldRoutineCycles(visible) : visible;
  return hourLines(leaveOutRoutine(lines, facts.timeZone), facts.timeZone);
}

/** Signs of life (heartbeats, empty scans) only show for an hour where nothing else happened, once. */
function withoutBusyHourNoise(entries: readonly TimelineEntry[], zone: string): TimelineEntry[] {
  const busy = new Set(entries.filter((e) => e.rank < 4).map((e) => hourKey(e.at, zone)));
  const seen = new Set<string>();
  return entries.filter((e) => {
    const hour = hourKey(e.at, zone);
    if (e.rank < 4) return true;
    if (busy.has(hour) || seen.has(hour)) return false;
    seen.add(hour);
    return true;
  });
}

function foldRoutineCycles(entries: readonly TimelineEntry[]): TimelineEntry[] {
  const eventful = new Set(entries.filter((e) => e.rank === 1).map((e) => e.cycle));
  const folds = new Map<string, CycleFold>();
  const out: (TimelineEntry | CycleFold)[] = [];
  for (const entry of entries) {
    if (entry.cycle === undefined || eventful.has(entry.cycle)) {
      out.push(entry);
      continue;
    }
    let fold = folds.get(entry.cycle);
    if (fold === undefined) {
      fold = { at: entry.at, cycle: entry.cycle, events: 0, planned: 0, prs: 0, green: 0 };
      folds.set(entry.cycle, fold);
      out.push(fold);
    }
    fold.events++;
    fold.planned += entry.planned ?? 0;
    if (entry.kind === "pr_opened") fold.prs++;
    if (entry.kind === "verdict") fold.green++;
  }
  return out.map((item) => ("icon" in item ? item : foldedEntry(item)));
}

function foldedEntry(fold: CycleFold): TimelineEntry {
  const summary = fold.planned === 0 && fold.prs === 0 ? "nothing to upgrade" : `${count(Math.max(fold.planned, fold.prs), "upgrade")}, ${prsSummary(fold)}`;
  return { at: fold.at, icon: "🔁", text: `${fold.cycle.replace("-", " ")}: ${summary}`, rank: 2, kind: "cycle", cycle: fold.cycle, events: fold.events };
}

function prsSummary({ prs, green }: CycleFold): string {
  if (prs === 0) return "no pull request opened";
  if (green < prs) return `${green} of ${prs} PRs green`;
  if (prs === 1) return "PR green";
  return prs === 2 ? "both PRs green" : `all ${prs} PRs green`;
}

/** Drops whole ranks of routine lines, least telling first, until the timeline fits; each hour says how much it left out. */
function leaveOutRoutine(entries: readonly TimelineEntry[], zone: string): (TimelineEntry | Gap)[] {
  let keep = 4;
  while (keep > 1 && entries.filter((e) => e.rank <= keep).length > MAX_TIMELINE_LINES) keep--;
  const hours = new Map<string, { kept: TimelineEntry[]; gap?: Gap }>();
  for (const entry of entries) {
    const key = hourKey(entry.at, zone);
    const hour = hours.get(key) ?? { kept: [] };
    hours.set(key, hour);
    if (entry.rank <= keep) hour.kept.push(entry);
    else hour.gap = { at: hour.gap?.at ?? entry.at, skipped: (hour.gap?.skipped ?? 0) + (entry.events ?? 1) };
  }
  return [...hours.values()].flatMap(({ kept, gap }) => (gap === undefined ? kept : [...kept, gap]));
}

function hourLines(rows: readonly (TimelineEntry | Gap)[], zone: string): string[] {
  let hour = "";
  return rows.flatMap((row) => {
    const key = hourKey(row.at, zone);
    const heading = key === hour ? [] : ["", `### ${hm(row.at, zone).slice(0, 2)}:00`, ""];
    hour = key;
    const line = "icon" in row ? `- ${hm(row.at, zone)} ${row.icon} ${row.text}` : `- _… ${count(row.skipped, "routine event")} left out this hour_`;
    return [...heading, line];
  });
}

function leftOver(facts: ReportFacts): string[] {
  const unfinished = facts.upgrades.filter((u) => u.outcome === "gave_up" || !KNOWN_OUTCOMES.has(u.outcome));
  return [
    ...(facts.notReached.length > 0 ? [`- ${count(facts.notReached.length, "package")} not reached tonight: ${facts.notReached.join(", ")}`] : []),
    ...facts.skipped.map((skip) => `- ${skip.name}: ${skip.reason}`),
    ...unfinished.map((u) => `- ${u.key}: ${u.outcome === "gave_up" ? "gave up" : outcomeWord(u.outcome)}, ${beforeDetail(u.verdict, 1)}`),
    ...facts.packageErrors.map((e) => `- ${e.key}: stopped on an error, ${e.reason}`)
  ];
}

export function fallbackOpening(facts: ReportFacts): string {
  const outcomes = (outcome: string) => facts.upgrades.filter((u) => u.outcome === outcome).length;
  const kinds = (kind: Interruption["kind"]) => facts.interruptions.filter((i) => i.kind === kind).length;
  const parts = [`Good morning! The crew worked ${facts.hours.toFixed(1)} hours and looked at ${count(facts.upgrades.length, "upgrade")}.`];
  const merged = outcomes("merged");
  const waiting = outcomes("pr_waiting");
  if (merged > 0) parts.push(`${merged} merged.`);
  if (waiting > 0) parts.push(`${count(waiting, "pull request")} ${waiting === 1 ? "waits" : "wait"} for your review.`);
  if (outcomes("gave_up") > 0) parts.push(`${outcomes("gave_up")} could not be made to pass, details below.`);
  if (kinds("drill") > 0) parts.push(`It survived ${count(kinds("drill"), "pull-the-plug drill")}.`);
  if (kinds("crash") > 0) parts.push(`It crashed for real ${times(kinds("crash"))} and picked up where it left off.`);
  if (kinds("stop") > 0) parts.push(`It was stopped ${times(kinds("stop"))}.`);
  if (!facts.finished) parts.push("The shift did not finish.");
  return parts.join(" ");
}

/**
 * What the Reporter agent is told. Tests and the SonarQube gate are spelled out as separate checks,
 * so "gate not run" is never read as "untested". Facts missing from an older log say "not recorded".
 */
export function reporterBrief(facts: ReportFacts): string {
  const zone = facts.timeZone;
  const upgrades = facts.upgrades.map((u) => ({
    package: what(u),
    outcome: outcomeSentence(u),
    tests: testsText(u.testsPassed),
    whatBrokeBeforeTirion: failureText(u),
    filesTirionChanged: changedText(u),
    tirionFixAttempts: u.tirionAttempts,
    sonarQubeFixAttempts: u.sonarFixAttempts ?? "not recorded",
    sonarQubeGate:
      u.gate === "not run" ? "not run, because no pull request was opened (publishing was off or the upgrade was given up)" : gateWords(u.gate),
    pullRequest: u.prUrl ?? "none",
    minutes: u.minutes ?? "not recorded"
  }));
  const interruptions = (kind: Interruption["kind"]) => facts.interruptions.filter((i) => i.kind === kind).map((i) => interruptionText(i, zone));
  const { runId, startedAt, endedAt, hours, cycles, tirionRuns, tirionUnavailable } = facts;
  return [
    "Facts about last night (JSON). Tests and the SonarQube quality gate are separate checks: an upgrade whose tests passed is tested, even if the gate did not run. " +
      "Pull-the-plug drills are deliberate crash-recovery tests, not crashes.",
    JSON.stringify({
      runId,
      timeZone: zone,
      startedAt,
      endedAt,
      shiftFinished: facts.finished,
      hours,
      cycles,
      headline: headline(facts),
      upgrades,
      realCrashes: interruptions("crash"),
      pullThePlugDrills: interruptions("drill"),
      cleanStops: interruptions("stop"),
      whatWentWrong: groupProblems(facts.problems).map((group) => problemLine(group, zone)),
      tirionRuns,
      tirionUnavailable,
      leftForAnotherNight: leftOver(facts).map((line) => line.slice(2))
    })
  ].join("\n");
}

// ------------------------------------------------------------------ wording

function what(u: LoggedUpgrade): string {
  return `${u.name} ${u.from} → ${u.to} (${u.bump})`;
}

function testsText(passed: boolean | undefined): string {
  if (passed === undefined) return "tests: not recorded";
  return passed ? "tests passed" : "tests failed";
}

function tirionText(u: LoggedUpgrade): string {
  const parts: string[] = [];
  const tries = count(u.tirionAttempts, "try", "tries");
  if (u.tirionAttempts > 0) parts.push(u.testsPassed === false || u.outcome === "gave_up" ? `could not fix the tests (${tries})` : `fixed the tests (${tries})`);
  if ((u.sonarFixAttempts ?? 0) > 0) parts.push(`${u.sonarFixAttempts} SonarQube fix(es)`);
  return parts.length > 0 ? parts.join(", ") : "not needed";
}

function gateWords(gate: string): string {
  switch (gate) {
    case "OK":
      return "passed";
    case "ERROR":
      return "FAILED";
    case "UNAVAILABLE":
      return "not verified (SonarQube not configured)";
    case "PENDING":
      return "not verified (no verdict in time)";
    case "not run":
      return "not run";
    default:
      return `not verified (${gate})`;
  }
}

function outcomeLabel(u: LoggedUpgrade): string {
  switch (u.outcome) {
    case "merged":
      return "✅ merged";
    case "pr_waiting":
      if (u.gate === "OK") return "open, gate passed";
      return u.gate === "ERROR" ? "❌ open, gate FAILED" : "⚠️ open, gate not verified";
    case "committed_locally":
      return "📦 committed locally, not published";
    case "gave_up":
      return "🏳️ gave up";
    default:
      return `❌ ${outcomeWord(u.outcome)}`;
  }
}

function outcomeWord(outcome: string): string {
  return outcome === "failed" ? "failed (stopped by an unexpected error)" : `ended with an unknown outcome "${outcome}"`;
}

function outcomeSentence(u: LoggedUpgrade): string {
  switch (u.outcome) {
    case "merged":
      return "merged after the SonarQube gate passed";
    case "pr_waiting":
      return `pull request ${prRef(u)} open, ${gateSentence(u)}`;
    case "committed_locally":
      return "committed on a local branch, not published";
    case "gave_up":
      return "gave up, the tests could not be made to pass";
    default:
      return `${outcomeWord(u.outcome)}: ${oneLine(u.verdict, 200)}`;
  }
}

function gateSentence(u: LoggedUpgrade): string {
  const fixes = u.sonarFixAttempts ?? 0;
  if (u.gate === "OK") return fixes > 0 ? "the SonarQube gate failed first and passed after Tirion's fix" : "the SonarQube gate passed";
  const still = fixes > 0 ? ` after ${count(fixes, "SonarQube fix attempt")} by Tirion` : "";
  return `the SonarQube gate is ${gateWords(u.gate)}${still}`;
}

function failureText(u: LoggedUpgrade): string {
  if (u.failure === undefined || u.failure === null) {
    if (!KNOWN_OUTCOMES.has(u.outcome)) return `the upgrade stopped on an unexpected error: \`${quoted(u.verdict)}\``;
    return u.failure === null ? "nothing, the tests passed straight away" : "not recorded in this log";
  }
  return `\`${quoted(u.failure)}\``;
}

function quoted(text: string): string {
  return oneLine(text, 240).replaceAll("`", "'");
}

function changedText(u: LoggedUpgrade): string {
  const parts: string[] = [];
  if (u.tirionAttempts > 0) parts.push(`for the tests: ${testFilesText(u)}`);
  if ((u.sonarFixAttempts ?? 0) > 0) {
    parts.push(u.sonarChangedFiles === undefined ? "files changed for SonarQube fixes: not recorded" : `for SonarQube: ${filesText(u.sonarChangedFiles)}`);
  }
  return parts.length > 0 ? parts.join("; ") : "nothing";
}

function testFilesText(u: LoggedUpgrade): string {
  if (u.changedFiles === undefined) return "not recorded in this log";
  if (u.changedFiles.length > 0) return filesText(u.changedFiles);
  return u.outcome === "gave_up" ? "nothing kept, the tests still failed" : "no files besides the package manifest";
}

function filesText(files: readonly string[]): string {
  return files.length > 0 ? files.map((file) => `\`${file}\``).join(", ") : "no files";
}

function prNumberOf(u: LoggedUpgrade): number | undefined {
  const number = u.prNumber ?? Number(/\/pull\/(\d+)/.exec(u.prUrl ?? "")?.[1]);
  return Number.isInteger(number) ? number : undefined;
}

function prRef(u: LoggedUpgrade): string {
  const number = prNumberOf(u);
  return number === undefined ? (u.prUrl ?? "?") : `#${number}`;
}

function prRefs(upgrades: readonly LoggedUpgrade[]): string {
  return upgrades.map(prRef).join(", ");
}

function prLink(u: LoggedUpgrade): string {
  if (!u.prUrl) return "—";
  const number = prNumberOf(u);
  return number === undefined ? `[pull request](${u.prUrl})` : `[#${number}](${u.prUrl})`;
}

function roleName(role: string): string {
  return `${role.charAt(0).toUpperCase()}${role.slice(1)}`;
}

function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : plural}`;
}

function times(n: number): string {
  return n === 1 ? "once" : `${n} times`;
}

function joinAnd(parts: readonly string[]): string {
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** The first `parts` pieces of "what: why: detail", leaving long detail (a test failure) to the section that owns it. */
function beforeDetail(text: string, parts: number): string {
  return oneLine(text.split(": ").slice(0, parts).join(": "), 200);
}

function afterFirst(text: string, separator: string): string {
  const index = text.indexOf(separator);
  return oneLine(index < 0 ? text : text.slice(index + separator.length), 200);
}

function firstSentence(text: string): string {
  return oneLine(text.split(/\.\s|\*\*/)[0] ?? text, 200);
}

// ------------------------------------------------------------------ time

const formats = new Map<string, { readonly time: Intl.DateTimeFormat; readonly day: Intl.DateTimeFormat }>();

function formatsFor(zone: string): { readonly time: Intl.DateTimeFormat; readonly day: Intl.DateTimeFormat } {
  let found = formats.get(zone);
  if (found === undefined) {
    found = {
      time: new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
      day: new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" })
    };
    formats.set(zone, found);
  }
  return found;
}

function dateOf(iso: string): Date | undefined {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function hm(iso: string, zone: string): string {
  const date = dateOf(iso);
  return date === undefined ? iso : formatsFor(zone).time.format(date);
}

function dayOf(iso: string, zone: string): string {
  const date = dateOf(iso);
  return date === undefined ? iso.slice(0, 10) : formatsFor(zone).day.format(date);
}

function hourKey(iso: string, zone: string): string {
  return `${dayOf(iso, zone)} ${hm(iso, zone).slice(0, 2)}`;
}

/** Rewrites ISO timestamps inside a message ("until 2026-12-21T04:30:00.123Z") as report times. */
function localTimes(text: string, zone: string): string {
  return text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, (iso) => hm(iso, zone));
}

function zoneLabel(zone: string, at: string): string {
  const offset = new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "shortOffset" })
    .formatToParts(dateOf(at) ?? new Date(0))
    .find((part) => part.type === "timeZoneName")
    ?.value.replace("GMT", "UTC");
  if (/^(Etc\/)?(UTC|GMT)$/.test(zone)) return "UTC";
  return `${zone} time (${offset ?? "offset unknown"})`;
}
