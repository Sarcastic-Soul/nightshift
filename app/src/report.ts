import type { NightEvent, Role } from "./log.js";
import { describeOutcome, type Outcome, type UpgradeSummary } from "./pipeline.js";

type LaterFields = "testsPassed" | "failure" | "changedFiles" | "sonarFixAttempts" | "prNumber" | "minutes";

/** An upgrade as the log recorded it. Logs written before a field existed lack it, so those are optional. */
export type LoggedUpgrade = Omit<UpgradeSummary, LaterFields> & Partial<Pick<UpgradeSummary, LaterFields>>;

type Moment = { readonly at: string; readonly message: string };

export type TimelineEntry = {
  readonly at: string;
  readonly icon: string;
  readonly text: string;
  /** Routine signs of life (heartbeats, empty scans): shown only for an hour where nothing else happened. */
  readonly quiet: boolean;
};

export type ReportFacts = {
  readonly runId: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly hours: number;
  readonly cycles: number;
  readonly upgrades: LoggedUpgrade[];
  readonly crashes: { readonly lastSignOfLife: string; readonly restartedAt: string }[];
  readonly resumes: Moment[];
  /** Deliberate pull-the-plug drills by `scripts/night.sh`. */
  readonly drills: Moment[];
  readonly rejections: Moment[];
  readonly problems: Moment[];
  readonly tirionRuns: number;
  readonly skipped: string[];
  readonly timeline: TimelineEntry[];
};

const TIMELINE_ICONS: Readonly<Record<string, string>> = {
  shift_start: "🌙",
  shift_resume: "▶️",
  plan: "🔭",
  origin_changed: "🔀",
  handoff: "🤝",
  tirion_run: "🔧",
  pr_opened: "📬",
  verdict: "⚖️",
  gave_up: "🏳️",
  rejected: "🚫",
  error: "⚠️",
  model_error: "🗣️",
  crash_detected: "💥",
  plug_drill: "🔌",
  resume: "↩️",
  stopped: "⏹️",
  heartbeat: "💤",
  shift_end: "☀️"
};

const MAX_TIMELINE_LINES = 30;

/** Collects the facts the report states. Only events in the log count: nothing is made up. */
export function collectFacts(runId: string, events: readonly NightEvent[], now: Date): ReportFacts {
  const startedAt = events.find((e) => e.kind === "shift_start")?.at ?? events[0]?.at ?? now.toISOString();
  const endedAt = [...events].reverse().find((e) => e.kind === "shift_end")?.at ?? now.toISOString();
  const latest = new Map<string, LoggedUpgrade>();
  for (const event of events) {
    if (event.kind === "upgrade_result" && event.data) {
      const summary = event.data as unknown as LoggedUpgrade;
      latest.set(summary.key, summary);
    }
  }
  const skipped = new Map<string, string>();
  for (const event of events) {
    if (event.kind !== "plan" || !event.data) continue;
    for (const skip of (event.data.skipped ?? []) as { name: string; reason: string }[]) {
      if (!skip.reason.startsWith("already handled")) skipped.set(skip.name, skip.reason);
    }
  }
  for (const key of latest.keys()) skipped.delete(key.slice(0, key.lastIndexOf("@")));
  const moments = (kind: string): Moment[] => events.filter((e) => e.kind === kind).map((e) => ({ at: e.at, message: e.message }));
  return {
    runId,
    startedAt,
    endedAt,
    hours: (Date.parse(endedAt) - Date.parse(startedAt)) / 3_600_000,
    cycles: new Set(events.filter((e) => e.kind === "plan").map((e) => e.message.split(":")[0])).size,
    upgrades: [...latest.values()],
    crashes: events
      .filter((e) => e.kind === "crash_detected")
      .map((e) => ({ lastSignOfLife: String(e.data?.lastSignOfLife ?? "?"), restartedAt: e.at })),
    resumes: moments("resume"),
    drills: moments("plug_drill"),
    rejections: moments("rejected"),
    problems: events.filter(isProblem).map((e) => ({ at: e.at, message: `${roleName(e.role)}: ${oneLine(e.message, 400)}` })),
    tirionRuns: events.filter((e) => e.kind === "tirion_run").length,
    skipped: [...skipped.entries()].map(([name, reason]) => `${name}: ${reason}`),
    timeline: timelineOf(events)
  };
}

function isProblem(event: NightEvent): boolean {
  switch (event.kind) {
    case "error":
    case "model_error":
    case "rejected":
    case "gave_up":
      return true;
    case "tirion_run":
      return /: (failed \(exit|timed out)/.test(event.message);
    case "verdict":
      return /: gate (?!OK\b)/.test(event.message);
    default:
      return false;
  }
}

function timelineOf(events: readonly NightEvent[]): TimelineEntry[] {
  return events.flatMap((event, index) => {
    const icon = TIMELINE_ICONS[event.kind];
    if (icon === undefined) return [];
    // A resume right after a detected crash says the same thing twice.
    if (event.kind === "shift_resume" && events[index - 1]?.kind === "crash_detected") return [];
    const emptyPlan = event.kind === "plan" && Array.isArray(event.data?.selected) && event.data.selected.length === 0;
    return [{ at: event.at, icon, text: `${roleName(event.role)}: ${oneLine(event.message, 160)}`, quiet: event.kind === "heartbeat" || emptyPlan }];
  });
}

// ------------------------------------------------------------------ rendering

const OUTCOMES: Record<Outcome, { readonly icon: string; readonly label: string }> = {
  merged: { icon: "✅", label: "merged" },
  pr_waiting: { icon: "🟡", label: "waiting for your approval" },
  committed_locally: { icon: "📦", label: "committed locally, not published" },
  gave_up: { icon: "🏳️", label: "gave up" }
};

export function renderReport(facts: ReportFacts, opening: string): string {
  return [
    `# 🌙 Night Shift morning report: ${facts.runId}, ${facts.startedAt.slice(0, 10)}`,
    "",
    opening,
    "",
    ...section("☕ Needs you this morning", needsYou(facts)),
    ...section("📊 The night in numbers", numbers(facts)),
    ...section("📦 Upgrades", upgradeTable(facts.upgrades)),
    ...section("🔧 What broke and how it was fixed", whatBroke(facts.upgrades)),
    ...section("🕰️ The night, hour by hour", timeline(facts.timeline)),
    ...section("💥 Crashes and restarts", crashes(facts)),
    ...section("😬 What went wrong", listOr(facts.problems.map((p) => `- ${clock(p.at)} ${p.message}`), "Nothing worth mentioning.")),
    ...(facts.skipped.length > 0 ? section("🌘 Left for another night", facts.skipped.map((skip) => `- ${skip}`)) : []),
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

function needsYou(facts: ReportFacts): string[] {
  const items: string[] = [];
  for (const u of facts.upgrades) {
    const what = `${u.name} ${u.from} → ${u.to} (${u.bump})`;
    if (u.outcome === "pr_waiting") items.push(`- 🟡 Review and approve ${prLink(u)}: ${what}, SonarQube gate ${gateText(u.gate)}`);
    if (u.outcome === "gave_up") items.push(`- 🏳️ Gave up on ${what}: ${oneLine(u.verdict, 200)}`);
    if (u.outcome === "committed_locally") items.push(`- 📦 ${what} is committed on a local branch only (${oneLine(u.verdict, 120)}); nothing was pushed`);
  }
  for (const rejection of facts.rejections) items.push(`- 🚫 ${clock(rejection.at)} ${oneLine(rejection.message, 200)}`);
  return listOr(items, "Nothing! No pull request waits for you, nothing was given up or rejected. Enjoy the coffee. ☕");
}

function numbers(facts: ReportFacts): string[] {
  const count = (outcome: Outcome) => facts.upgrades.filter((u) => u.outcome === outcome).length;
  const gates = (status: string) => facts.upgrades.filter((u) => u.gate === status).length;
  const fixes = tirionFixes(facts.upgrades);
  const minutes = facts.upgrades.flatMap((u) => (u.minutes === undefined ? [] : [u.minutes]));
  const noVerdict = facts.upgrades.length - gates("OK") - gates("ERROR");
  return [
    `| | |`,
    `|---|---|`,
    `| Shift | ${clock(facts.startedAt)} → ${clock(facts.endedAt)} (${facts.hours.toFixed(1)} h) |`,
    `| Scan cycles | ${facts.cycles} |`,
    `| Upgrades merged | ${count("merged")} |`,
    `| Pull requests waiting for you | ${count("pr_waiting")} |`,
    `| Committed locally only | ${count("committed_locally")} |`,
    `| Gave up | ${count("gave_up")} |`,
    `| Tirion runs | ${facts.tirionRuns} |`,
    `| Tirion fixes that worked | ${fixes.worked} |`,
    `| Tirion fixes that failed | ${fixes.failed} |`,
    `| SonarQube gates passed | ${gates("OK")} |`,
    `| SonarQube gates failed | ${gates("ERROR")} |`,
    ...(noVerdict > 0 ? [`| SonarQube gate not run or no verdict | ${noVerdict} |`] : []),
    `| Minutes of upgrade work | ${minutes.length > 0 ? Math.round(minutes.reduce((a, b) => a + b, 0)) : "not recorded"} |`,
    `| Crashes survived | ${facts.crashes.length} |`
  ];
}

/** One fix job per upgrade and kind: the test fix worked unless the crew gave up; a SonarQube fix worked if the gate ended OK. */
function tirionFixes(upgrades: readonly LoggedUpgrade[]): { worked: number; failed: number } {
  let worked = 0;
  let failed = 0;
  for (const u of upgrades) {
    if (u.tirionAttempts > 0) {
      if (u.outcome === "gave_up") failed++;
      else worked++;
    }
    if ((u.sonarFixAttempts ?? 0) > 0) {
      if (u.gate === "OK") worked++;
      else failed++;
    }
  }
  return { worked, failed };
}

function upgradeTable(upgrades: readonly LoggedUpgrade[]): string[] {
  if (upgrades.length === 0) return ["Nothing was upgraded tonight."];
  return [
    "| Package | From → to | Bump | Tests | Tirion | SonarQube gate | Outcome | PR |",
    "|---|---|---|---|---|---|---|---|",
    ...upgrades.map((u) =>
      [
        `**${u.name}**`,
        `${u.from} → ${u.to}`,
        u.bump,
        testsText(u.testsPassed),
        tirionText(u),
        gateText(u.gate),
        `${OUTCOMES[u.outcome].icon} ${OUTCOMES[u.outcome].label}`,
        prLink(u)
      ]
        .map((cell) => cell.replaceAll("|", "\\|"))
        .join(" | ")
    ).map((row) => `| ${row} |`)
  ];
}

function whatBroke(upgrades: readonly LoggedUpgrade[]): string[] {
  const touched = upgrades.filter((u) => u.tirionAttempts > 0 || (u.sonarFixAttempts ?? 0) > 0);
  if (touched.length === 0) return ["Nothing broke tonight, so Tirion had no code to fix. 😴"];
  return touched.flatMap((u) => {
    const attempts = [`${u.tirionAttempts} for the tests`];
    if (u.sonarFixAttempts !== undefined) attempts.push(`${u.sonarFixAttempts} for SonarQube`);
    return [
      `### ${OUTCOMES[u.outcome].icon} ${u.name} ${u.from} → ${u.to}`,
      "",
      `- **What broke:** ${failureText(u)}`,
      `- **What Tirion changed:** ${changedText(u)}`,
      `- **Attempts:** ${attempts.join(", ")}`,
      `- **Result:** ${describeOutcome(u)}; ${testsText(u.testsPassed)}`,
      ""
    ];
  });
}

function timeline(entries: readonly TimelineEntry[]): string[] {
  const byHour = new Map<string, TimelineEntry[]>();
  for (const entry of entries) {
    const hour = entry.at.slice(0, 13);
    byHour.set(hour, [...(byHour.get(hour) ?? []), entry]);
  }
  const shown = [...byHour.values()].flatMap((hour) => {
    const busy = hour.filter((e) => !e.quiet);
    return busy.length > 0 ? busy : hour.slice(0, 1);
  });
  if (shown.length === 0) return ["The log has no events yet."];
  // Keep the start and the end of the night when it was too busy to show everything.
  const keepEnd = 5;
  const cut = shown.length > MAX_TIMELINE_LINES;
  const head = cut ? shown.slice(0, MAX_TIMELINE_LINES - keepEnd) : shown;
  const end = cut ? shown.slice(-keepEnd) : [];
  return [...hourLines(head), ...(cut ? [`- _… ${shown.length - head.length - end.length} more events in night.log …_`] : []), ...hourLines(end)];
}

function hourLines(entries: readonly TimelineEntry[]): string[] {
  let hour = "";
  return entries.flatMap((entry) => {
    const heading = entry.at.slice(0, 13) === hour ? [] : ["", `### ${entry.at.slice(11, 13)}:00 UTC`, ""];
    hour = entry.at.slice(0, 13);
    return [...heading, `- ${clock(entry.at, false)} ${entry.icon} ${entry.text}`];
  });
}

function crashes(facts: ReportFacts): string[] {
  return listOr(
    [
      ...facts.drills.map((drill) => `- 🔌 ${clock(drill.at)} Deliberate pull-the-plug drill: ${drill.message}`),
      ...facts.crashes.map((crash) => `- 💥 Went down after ${clock(crash.lastSignOfLife)}, back up at ${clock(crash.restartedAt)}.`),
      ...facts.resumes.map((resume) => `- ↩️ ${clock(resume.at)} ${resume.message}`)
    ],
    "None. The crew ran straight through."
  );
}

export function fallbackOpening(facts: ReportFacts): string {
  const merged = facts.upgrades.filter((u) => u.outcome === "merged").length;
  const waiting = facts.upgrades.filter((u) => u.outcome === "pr_waiting").length;
  const failed = facts.upgrades.filter((u) => u.outcome === "gave_up").length;
  const parts = [`Good morning! The crew worked ${facts.hours.toFixed(1)} hours and looked at ${facts.upgrades.length} upgrade(s).`];
  if (merged + waiting > 0) parts.push(`${merged} merged and ${waiting} wait for your approval.`);
  if (failed > 0) parts.push(`${failed} could not be made to pass, details below.`);
  if (facts.crashes.length > 0) parts.push(`It crashed ${facts.crashes.length} time(s) and picked up where it left off.`);
  return parts.join(" ");
}

/**
 * What the Reporter agent is told. Tests and the SonarQube gate are spelled out as separate checks,
 * so "gate not run" is never read as "untested". Facts missing from an older log say "not recorded".
 */
export function reporterBrief(facts: ReportFacts): string {
  const upgrades = facts.upgrades.map((u) => ({
    package: `${u.name} ${u.from} → ${u.to} (${u.bump})`,
    outcome: describeOutcome(u),
    tests: testsText(u.testsPassed),
    whatBrokeBeforeTirion: failureText(u),
    filesTirionChanged: changedText(u),
    tirionFixAttempts: u.tirionAttempts,
    sonarQubeFixAttempts: u.sonarFixAttempts ?? "not recorded",
    sonarQubeGate:
      u.gate === "not run" ? "not run, because no pull request was opened (publishing was off or the upgrade was given up)" : u.gate,
    pullRequest: u.prUrl ?? "none",
    minutes: u.minutes ?? "not recorded"
  }));
  const { runId, startedAt, endedAt, hours, cycles, crashes, resumes, drills, problems, tirionRuns, skipped } = facts;
  return [
    "Facts about last night (JSON). Tests and the SonarQube quality gate are separate checks: an upgrade whose tests passed is tested, even if the gate did not run.",
    JSON.stringify({ runId, startedAt, endedAt, hours, cycles, upgrades, crashes, resumes, drills, problems, tirionRuns, skipped })
  ].join("\n");
}

// ------------------------------------------------------------------ wording

function testsText(passed: boolean | undefined): string {
  if (passed === undefined) return "tests: not recorded";
  return passed ? "tests passed" : "tests failed";
}

function tirionText(u: LoggedUpgrade): string {
  const parts: string[] = [];
  const tries = `${u.tirionAttempts} ${u.tirionAttempts === 1 ? "try" : "tries"}`;
  if (u.tirionAttempts > 0) parts.push(u.outcome === "gave_up" ? `could not fix the tests (${tries})` : `fixed the tests (${tries})`);
  if ((u.sonarFixAttempts ?? 0) > 0) parts.push(`${u.sonarFixAttempts} SonarQube fix(es)`);
  return parts.length > 0 ? parts.join(", ") : "not needed";
}

function gateText(gate: string): string {
  if (gate === "OK") return "✅ passed";
  if (gate === "ERROR") return "❌ failed";
  if (gate === "UNAVAILABLE") return "unavailable (SonarQube not configured)";
  if (gate === "PENDING") return "no verdict (timed out waiting)";
  return gate;
}

function failureText(u: LoggedUpgrade): string {
  if (u.failure === undefined) return "not recorded in this log";
  if (u.failure === null) return "nothing, the tests passed straight away";
  return `\`${oneLine(u.failure, 240).replaceAll("`", "'")}\``;
}

function changedText(u: LoggedUpgrade): string {
  if (u.changedFiles === undefined) return "not recorded in this log";
  if (u.changedFiles.length > 0) return u.changedFiles.map((file) => `\`${file}\``).join(", ");
  return u.outcome === "gave_up" ? "nothing kept, the tests still failed" : "no files besides the package manifest";
}

function prLink(u: LoggedUpgrade): string {
  if (!u.prUrl) return "—";
  const number = u.prNumber ?? Number(/\/pull\/(\d+)/.exec(u.prUrl)?.[1]);
  return Number.isInteger(number) ? `[#${number}](${u.prUrl})` : `[pull request](${u.prUrl})`;
}

function roleName(role: Role): string {
  return `${role[0]?.toUpperCase()}${role.slice(1)}`;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function clock(iso: string, withZone = true): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().slice(11, 16) + (withZone ? " UTC" : "");
}
