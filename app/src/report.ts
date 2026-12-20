import type { NightEvent } from "./log.js";
import { describeOutcome, type UpgradeSummary } from "./pipeline.js";

export type ReportFacts = {
  readonly runId: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly hours: number;
  readonly cycles: number;
  readonly upgrades: UpgradeSummary[];
  readonly crashes: { readonly lastSignOfLife: string; readonly restartedAt: string }[];
  readonly resumes: { readonly at: string; readonly message: string }[];
  readonly problems: { readonly at: string; readonly message: string }[];
  readonly tirionRuns: number;
  readonly skipped: string[];
};

/** Collects the facts the report states. Only events in the log count: nothing is made up. */
export function collectFacts(runId: string, events: readonly NightEvent[], now: Date): ReportFacts {
  const startedAt = events.find((e) => e.kind === "shift_start")?.at ?? events[0]?.at ?? now.toISOString();
  const endedAt = [...events].reverse().find((e) => e.kind === "shift_end")?.at ?? now.toISOString();
  const latest = new Map<string, UpgradeSummary>();
  for (const event of events) {
    if (event.kind === "upgrade_result" && event.data) {
      const summary = event.data as unknown as UpgradeSummary;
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
    resumes: events.filter((e) => e.kind === "resume").map((e) => ({ at: e.at, message: e.message })),
    problems: events
      .filter((e) => ["error", "model_error", "rejected", "gave_up"].includes(e.kind))
      .map((e) => ({ at: e.at, message: e.message })),
    tirionRuns: events.filter((e) => e.kind === "tirion_run").length,
    skipped: [...skipped.entries()].map(([name, reason]) => `${name}: ${reason}`)
  };
}

const ICON: Record<UpgradeSummary["outcome"], string> = {
  merged: "✅",
  pr_waiting: "🟡",
  committed_locally: "📦",
  gave_up: "❌"
};

export function renderReport(facts: ReportFacts, opening: string): string {
  const count = (outcome: UpgradeSummary["outcome"]) => facts.upgrades.filter((u) => u.outcome === outcome).length;
  const lines = [
    `# 🌙 Night Shift morning report: ${facts.runId}`,
    "",
    opening,
    "",
    "## The night in numbers",
    "",
    `| | |`,
    `|---|---|`,
    `| Shift | ${clock(facts.startedAt)} → ${clock(facts.endedAt)} (${facts.hours.toFixed(1)} h) |`,
    `| Scan cycles | ${facts.cycles} |`,
    `| Upgrades merged | ${count("merged")} |`,
    `| Pull requests waiting for you | ${count("pr_waiting")} |`,
    `| Committed locally only | ${count("committed_locally")} |`,
    `| Gave up | ${count("gave_up")} |`,
    `| Tirion runs | ${facts.tirionRuns} |`,
    `| Crashes survived | ${facts.crashes.length} |`,
    "",
    "## Upgrades",
    ""
  ];
  if (facts.upgrades.length === 0) lines.push("Nothing was upgraded tonight.");
  for (const u of facts.upgrades) {
    lines.push(`- ${ICON[u.outcome]} **${u.name}** ${u.from} → ${u.to} (${u.bump}): ${describeOutcome(u)}; ${testsText(u.testsPassed)}`);
    if (u.verdict) lines.push(`  - Verifier: ${u.verdict.replace(/\s+/g, (ws) => (ws.includes("\n") ? " " : ws))}`);
  }
  lines.push("", "## Crashes and restarts", "");
  if (facts.crashes.length === 0 && facts.resumes.length === 0) lines.push("None. The crew ran straight through.");
  for (const crash of facts.crashes) lines.push(`- 💥 Went down after ${clock(crash.lastSignOfLife)}, back up at ${clock(crash.restartedAt)}.`);
  for (const resume of facts.resumes) lines.push(`- ↩️ ${clock(resume.at)} ${resume.message}`);
  lines.push("", "## What went wrong", "");
  if (facts.problems.length === 0) lines.push("Nothing worth mentioning.");
  for (const problem of facts.problems) lines.push(`- ${clock(problem.at)} ${problem.message}`);
  if (facts.skipped.length > 0) {
    lines.push("", "## Left for another night", "");
    for (const skip of facts.skipped) lines.push(`- ${skip}`);
  }
  lines.push("", `_Full timestamped log: \`runs/${facts.runId}/night.log\`._`, "");
  return lines.join("\n");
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
 * so "gate not run" is never read as "untested".
 */
export function reporterBrief(facts: ReportFacts): string {
  const upgrades = facts.upgrades.map((u) => ({
    package: `${u.name} ${u.from} → ${u.to} (${u.bump})`,
    outcome: describeOutcome(u),
    tests: testsText(u.testsPassed),
    sonarQubeGate:
      u.gate === "not run" ? "not run, because no pull request was opened (publishing was off or the upgrade was given up)" : u.gate,
    tirionFixAttempts: u.tirionAttempts
  }));
  return [
    "Facts about last night (JSON). Tests and the SonarQube quality gate are separate checks: an upgrade whose tests passed is tested, even if the gate did not run.",
    JSON.stringify({ ...facts, upgrades })
  ].join("\n");
}

function testsText(passed: boolean | undefined): string {
  if (passed === undefined) return "tests: not recorded";
  return passed ? "tests passed" : "tests failed";
}

function clock(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toISOString().slice(11, 16) + " UTC";
}
