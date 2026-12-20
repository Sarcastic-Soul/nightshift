import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  planOmegaDurableTaskRecovery,
  replayOmegaDurableTaskEpoch,
  runOmegaDurableTaskEpoch,
  type JsonValue,
  type OmegaDurableTaskEpochReceipt,
  type OmegaDurableTaskJournalRecord,
  type OmegaDurableTaskJournalStore,
  type OmegaDurableTaskStepDefinition,
  type OmegaDurableTaskStepHandlerContext
} from "@future-agi/omega-core";
import type { NightConfig } from "./config.js";
import { errorText, type CrewVoice } from "./crew.js";
import { mustExec, realSleep, tail, withRetries, type Exec, type ExecResult, type Sleep } from "./exec.js";
import type { NightLog, Role } from "./log.js";
import type { GateResult, SonarClient } from "./sonar.js";
import { sonarIssuesPrompt, testFailurePrompt, type TirionWorker } from "./tirion.js";
import {
  branchName,
  classifyBump,
  parseOutdated,
  planUpgrades,
  upgradeKey,
  type OutdatedPackage,
  type PackageManifest,
  type UpgradeCandidate,
  type UpgradePlan
} from "./upgrades.js";

export const TASK_ID = "night-shift-deps";
export const SCAN_STEPS = ["sync", "scan", "plan"] as const;
export const UPGRADE_STEPS = ["prepare", "bump", "test", "tirion-fix", "open-pr", "verify-gate"] as const;

const MINUTE = 60_000;
/** A long step logs a sign of life at least this often, so a stall or a crash time is visible. */
export const HEARTBEAT_MS = 15 * MINUTE;
/** How long to wait before trying again when Tirion could not run at all (usage limit, auth, crash). */
const TIRION_RETRY_WAITS_MS: readonly number[] = [15 * MINUTE, 30 * MINUTE];
const GH_TIMEOUT_MS = 2 * MINUTE;
const GIT_TIMEOUT_MS = 5 * MINUTE;
const NPM_TIMEOUT_MS = 10 * MINUTE;
/** Near the deadline, Tirion and the gate still get at least this long. */
const MIN_TIRION_MS = 5 * MINUTE;
const MIN_GATE_MS = 2 * MINUTE;

export interface PipelineDeps {
  readonly config: NightConfig;
  readonly exec: Exec;
  readonly log: NightLog;
  readonly crew: CrewVoice;
  readonly tirion: TirionWorker;
  readonly sonar: SonarClient;
  readonly journal: OmegaDurableTaskJournalStore;
  /** When the shift ends (ms since the epoch). Waits and timeouts do not run past it. */
  readonly deadline: number;
  /** Injected so tests can run retries and waits on a fake clock. */
  readonly sleep?: Sleep;
  readonly now?: () => number;
}

export type TestResult = { readonly passed: boolean; readonly output: string };
export type FixResult = {
  readonly needed: boolean;
  readonly passed: boolean;
  readonly attempts: number;
  readonly changedFiles: string[];
  readonly note: string;
};
export type PrResult = {
  readonly opened: boolean;
  readonly number: number | null;
  readonly url: string | null;
  readonly reason: string;
  /** Set when an error, not a decision, kept the pull request from opening. */
  readonly error?: string;
  /** The commit pushed to the pull request's branch, and when, so the verifier waits for SonarQube to analyse it. */
  readonly head?: string;
  readonly pushedAt?: number;
};
/** `failed`: an unexpected error stopped this upgrade; the reason is in the verdict. */
export type Outcome = "merged" | "pr_waiting" | "committed_locally" | "gave_up" | "failed";
export type VerifyResult = {
  readonly outcome: Outcome;
  readonly gate: string;
  readonly sonarFixAttempts: number;
  /** Files Tirion changed to fix SonarQube issues (committed and pushed). */
  readonly sonarChangedFiles: string[];
  readonly verdict: string;
};
export type UpgradeSummary = UpgradeCandidate & {
  readonly key: string;
  readonly outcome: Outcome;
  readonly gate: string;
  readonly prUrl: string | null;
  readonly tirionAttempts: number;
  /** Whether `npm test` passed on the upgrade (after any Tirion fix). Separate from the SonarQube gate. */
  readonly testsPassed: boolean;
  readonly verdict: string;
  /** What the first test run reported before Tirion stepped in; `null` when the tests passed straight away. */
  readonly failure: string | null;
  /** Files Tirion changed to make the tests pass (empty when it was not needed or did not succeed). */
  readonly changedFiles: string[];
  readonly sonarFixAttempts: number;
  /** Files Tirion changed to fix SonarQube issues. */
  readonly sonarChangedFiles: string[];
  readonly prNumber: number | null;
  /** Wall-clock minutes from the `prepare` step starting to the `verify-gate` step finishing. */
  readonly minutes: number;
};

type Handler = (ctx: OmegaDurableTaskStepHandlerContext) => Promise<unknown>;

/** A Tirion run that happened (`changed`: whether it touched the work tree), or why Tirion could not run before the deadline. */
type TirionRun = { readonly ran: true; readonly run: ExecResult; readonly changed: boolean } | { readonly ran: false; readonly reason: string };

/** What the SonarQube fix loop did so far; kept when an error stops it. */
type SonarProgress = { attempts: number; readonly files: string[] };

/** The crew's work for one shift, as Omega durable-task epochs that survive a crash. */
export class NightPipeline {
  private readonly appDir: string;
  private readonly sleep: Sleep;
  private readonly now: () => number;

  constructor(private readonly deps: PipelineDeps) {
    this.appDir = join(deps.config.workDir, deps.config.appSubdir);
    this.sleep = deps.sleep ?? realSleep;
    this.now = deps.now ?? Date.now;
  }

  /** Scout: sync the clone, find outdated packages and pick tonight's upgrades. Epoch `cycle-<n>`. */
  async scanCycle(cycle: number): Promise<UpgradePlan> {
    const epochId = `cycle-${cycle}`;
    const receipt = await this.runEpoch(epochId, "scout", [
      this.step("sync", async () => this.sync()),
      this.step("scan", async () => this.scan()),
      this.step("plan", async (ctx) => this.plan(ctx.priorResults.scan as unknown as OutdatedPackage[], epochId))
    ]);
    const failed = receipt.steps.find((s) => s.status === "failed");
    if (failed) throw new Error(`${epochId} stopped at ${failed.stepId}: ${failed.error ?? receipt.summary}`);
    return resultOf<UpgradePlan & { notes: string }>(receipt, "plan") ?? { selected: [], skipped: [] };
  }

  /**
   * Upgrader → Tirion → Verifier for one package. Epoch `upgrade-<name>@<version>`, six steps. A step
   * that throws ends the upgrade with outcome `failed`; the epoch is never run again tonight.
   */
  async upgrade(candidate: UpgradeCandidate): Promise<UpgradeSummary> {
    const key = upgradeKey(candidate);
    const prior = (ctx: OmegaDurableTaskStepHandlerContext) => ctx.priorResults as unknown as Record<string, never>;
    const epochId = `upgrade-${key}`;
    const startedAt = this.now();
    // The journal refuses to run a failed step again, so an epoch that failed before is only replayed and reported.
    const failedBefore = (await this.deps.journal.list({ taskId: TASK_ID, epochId, status: "failed" })).length > 0;
    const receipt = failedBefore
      ? await replayOmegaDurableTaskEpoch({ taskId: TASK_ID, epochId, journal: this.deps.journal })
      : await this.runEpoch(epochId, "upgrader", [
          this.step("prepare", async () => this.prepareBranch(candidate)),
          this.step("bump", async () => this.bump(candidate)),
          this.step("test", async () => this.runTests("upgrader", `tests after bumping ${key}`)),
          this.step("tirion-fix", async (ctx) => this.fixWithTirion(candidate, prior(ctx).test as TestResult)),
          this.step("open-pr", async (ctx) => this.openPullRequest(candidate, prior(ctx)["tirion-fix"] as FixResult)),
          this.step("verify-gate", async (ctx) => this.verify(candidate, prior(ctx)["open-pr"] as PrResult))
        ]);
    const failed = receipt.steps.find((s) => s.status === "failed");
    if (failed && !failedBefore) {
      this.deps.log.event("upgrader", "error", `${key} stopped at the ${failed.stepId} step; it is not tried again tonight: ${failed.error ?? "no error recorded"}`, {
        key,
        stepId: failed.stepId
      });
    }
    const summary = summarize(candidate, receipt, await this.minutesSpent(epochId, startedAt));
    this.reportResult(summary);
    return summary;
  }

  /** Upgrades already finished or failed in an earlier epoch, read back from the journal. Never planned again tonight. */
  async handledUpgrades(): Promise<Set<string>> {
    return this.upgradeKeys((record) => record.status === "failed" || (record.stepId === "verify-gate" && record.status === "succeeded"));
  }

  // ---------------------------------------------------------------- durable plumbing

  private async upgradeKeys(match: (record: OmegaDurableTaskJournalRecord) => boolean): Promise<Set<string>> {
    const records = await this.deps.journal.list({ taskId: TASK_ID });
    return new Set(records.filter((r) => r.epochId.startsWith("upgrade-") && match(r)).map((r) => r.epochId.slice("upgrade-".length)));
  }

  /** Logs the one `upgrade_result` an upgrade gets; a replay of an upgrade that was already reported logs nothing. */
  private reportResult(summary: UpgradeSummary): void {
    const { log } = this.deps;
    if (log.events().some((e) => e.kind === "upgrade_result" && e.data?.key === summary.key)) return;
    log.event("verifier", "upgrade_result", `${summary.key}: ${describeOutcome(summary)}`, summary);
  }

  /** Backstop: every upgrade whose step failed gets its `upgrade_result`, even if the process died right after the failure. */
  private async reportFailedUpgrades(outdated: readonly OutdatedPackage[]): Promise<void> {
    for (const key of await this.upgradeKeys((record) => record.status === "failed")) {
      const at = key.lastIndexOf("@");
      const name = key.slice(0, at);
      const to = key.slice(at + 1);
      const known = outdated.find((p) => p.name === name);
      const from = known?.current ?? "?";
      await this.upgrade({ name, from, to, bump: classifyBump(from, to), dev: known?.dev ?? false });
    }
  }

  /**
   * Minutes from `prepare` starting to `verify-gate` finishing, read from the journal so an upgrade
   * resumed after a crash counts from its first start. Falls back to this process's own clock.
   */
  private async minutesSpent(epochId: string, fallbackStart: number): Promise<number> {
    const records = await this.deps.journal.list({ taskId: TASK_ID, epochId });
    const started = records.find((r) => r.stepId === "prepare")?.createdAt;
    const finished = records.find((r) => r.stepId === "verify-gate" && r.status === "succeeded")?.updatedAt;
    const from = started ? Date.parse(started) : fallbackStart;
    const to = finished ? Date.parse(finished) : this.now();
    return Math.max(0, Math.round((to - from) / 6_000) / 10);
  }

  private step(stepId: string, handler: Handler): OmegaDurableTaskStepDefinition {
    return {
      stepId,
      stepKind: "activity",
      handler: async (ctx) => ({ result: (await handler(ctx)) as JsonValue })
    };
  }

  /**
   * Runs an epoch, resuming it when an earlier process died part-way. Succeeded steps replay from the
   * journal without running again. A step left `started` by a killed process is taken over: the
   * shift holds a lock file, so no other driver can still be running it.
   */
  private async runEpoch(epochId: string, role: Role, steps: OmegaDurableTaskStepDefinition[]): Promise<OmegaDurableTaskEpochReceipt> {
    const { journal, log } = this.deps;
    const expectedStepIds = steps.map((s) => s.stepId);
    const recovery = await planOmegaDurableTaskRecovery({ taskId: TASK_ID, epochId, journal, expectedStepIds });
    const done = recovery.completedStepIds.length;
    if (done === steps.length) {
      log.info(role, `${epochId}: already finished, replaying ${done} steps from the journal`);
    } else if (recovery.failedStepIds.length === 0 && (done > 0 || recovery.startedStepIds.length > 0)) {
      // Only a real crash leaves this: a step started and never finished, or finished steps and no failure.
      const next = recovery.nextStepId ?? recovery.startedStepIds[0] ?? "?";
      const position = expectedStepIds.indexOf(next) + 1;
      log.event(role, "resume", `${epochId}: resuming at step ${position} of ${steps.length} (${next}); ${done} finished steps replay from the journal`, {
        epochId,
        step: position,
        of: steps.length,
        stepId: next,
        interrupted: recovery.startedStepIds
      });
    }
    return runOmegaDurableTaskEpoch({
      taskId: TASK_ID,
      epochId,
      steps,
      journal,
      takeOverStepIds: recovery.startedStepIds,
      claimLeaseMs: 3 * 60 * 60 * 1000
    });
  }

  // ---------------------------------------------------------------- scout

  private async sync(): Promise<{ commit: string }> {
    const { config, exec } = this.deps;
    this.clearStaleGitLock("scout");
    const clone = await exec("git", ["rev-parse", "--is-inside-work-tree"], { cwd: config.workDir });
    if (clone.code !== 0) {
      this.deps.log.info("scout", `cloning ${config.repoUrl} into ${config.workDir}`);
      await this.network("git", ["clone", config.repoUrl, config.workDir], join(config.workDir, ".."), NPM_TIMEOUT_MS);
    } else {
      await this.trackConfiguredRepo();
    }
    await this.resetTo(`origin/${config.baseBranch}`, ["checkout", "--detach"]);
    const commit = (await this.git(["rev-parse", "HEAD"])).stdout.trim();
    await this.npmInstallClean();
    this.deps.log.info("scout", `clone synced to ${config.baseBranch} at ${commit.slice(0, 8)}`);
    return { commit };
  }

  /** An old clone keeps whatever `origin` it was made with; branches and pull requests must reach `repoUrl`. */
  private async trackConfiguredRepo(): Promise<void> {
    const { config, exec, log } = this.deps;
    const current = await exec("git", ["remote", "get-url", "origin"], { cwd: config.workDir });
    const url = current.stdout.trim();
    if (current.code !== 0) {
      await this.git(["remote", "add", "origin", config.repoUrl]);
      log.event("scout", "origin_changed", `the clone had no origin; set it to ${config.repoUrl}`, { from: null, to: config.repoUrl });
    } else if (url !== config.repoUrl) {
      await this.git(["remote", "set-url", "origin", config.repoUrl]);
      log.event("scout", "origin_changed", `the clone's origin pointed at ${url}; switched it to ${config.repoUrl}`, { from: url, to: config.repoUrl });
    }
  }

  private async scan(): Promise<OutdatedPackage[]> {
    const result = await this.deps.exec("npm", ["outdated", "--json"], { cwd: this.appDir, timeoutMs: 5 * MINUTE });
    // npm outdated exits 1 when it finds something; only a missing or broken report is an error.
    if (result.code > 1 || (result.code === 1 && result.stdout.trim() === "")) {
      throw new Error(`npm outdated failed (exit ${result.code}): ${tail(result.stderr, 600)}`);
    }
    const outdated = parseOutdated(result.stdout, this.manifest());
    this.deps.log.info("scout", `found ${outdated.length} outdated packages${outdated.length ? `: ${outdated.map((p) => `${p.name} ${p.current}→${p.latest}`).join(", ")}` : ""}`);
    return outdated;
  }

  private async plan(outdated: OutdatedPackage[], epochId: string): Promise<UpgradePlan & { notes: string }> {
    const { config, crew, log } = this.deps;
    await this.reportFailedUpgrades(outdated);
    const plan = planUpgrades(outdated, {
      allowMajor: config.allowMajor,
      max: config.maxUpgradesPerCycle,
      alreadyHandled: await this.handledUpgrades()
    });
    const list = plan.selected.map((c) => `${c.name} ${c.from} → ${c.to} (${c.bump}${c.dev ? ", dev" : ""})`);
    const fallback = plan.selected.map((c) => `${c.name}: ${riskLine(c)}`).join("\n");
    const notes = plan.selected.length === 0 ? "" : await crew.ask("scout", `Selected upgrades:\n${list.join("\n")}`, fallback);
    log.event("scout", "plan", `${epochId}: handing ${plan.selected.length} upgrades to the upgrader${list.length ? `: ${list.join("; ")}` : ""}`, {
      selected: plan.selected,
      skipped: plan.skipped
    });
    for (const skip of plan.skipped) log.info("scout", `skipping ${skip.name}: ${skip.reason}`);
    if (notes) log.info("scout", `risk notes:\n${notes}`);
    return { ...plan, notes };
  }

  // ---------------------------------------------------------------- upgrader

  private async prepareBranch(candidate: UpgradeCandidate): Promise<{ branch: string; base: string }> {
    const branch = branchName(candidate);
    this.clearStaleGitLock("upgrader");
    await this.resetTo(`origin/${this.deps.config.baseBranch}`, ["checkout", "-B", branch]);
    const base = (await this.git(["rev-parse", "HEAD"])).stdout.trim();
    await this.npmInstallClean();
    this.deps.log.info("upgrader", `on branch ${branch} from ${base.slice(0, 8)}`);
    return { branch, base };
  }

  private async bump(candidate: UpgradeCandidate): Promise<{ spec: string }> {
    const current = this.declaredSpec(candidate.name);
    const exact = current !== undefined && /^\d/.test(current);
    const args = ["install", `${candidate.name}@${candidate.to}`, exact ? "--save-exact" : "--save-prefix=^"];
    if (candidate.dev) args.push("--save-dev");
    await this.network("npm", args, this.appDir, NPM_TIMEOUT_MS);
    const spec = this.declaredSpec(candidate.name) ?? "?";
    this.deps.log.info("upgrader", `bumped ${candidate.name} ${candidate.from} → ${candidate.to} (package.json now says ${spec})`);
    return { spec };
  }

  private async runTests(role: Role, label: string): Promise<TestResult> {
    const result = await this.deps.exec("npm", ["test"], { cwd: this.appDir, timeoutMs: this.deps.config.testTimeoutMs });
    const passed = result.code === 0 && !result.timedOut;
    const output = tail(`${result.stdout}\n${result.stderr}`, 6000);
    this.deps.log.event(role, "tests", `${label}: ${passed ? "passed" : testFailure(result)}`);
    return { passed, output };
  }

  private async fixWithTirion(candidate: UpgradeCandidate, test: TestResult): Promise<FixResult> {
    if (test.passed) return { needed: false, passed: true, attempts: 0, changedFiles: [], note: "tests passed without code changes" };
    const { config, log } = this.deps;
    const key = upgradeKey(candidate);
    if ((await this.changedFiles()).length > 0) {
      // Only an interrupted earlier run of this step leaves source edits behind: start again from the clean bump.
      log.event("upgrader", "leftover_discarded", `threw away leftover edits from an interrupted Tirion run on ${key}`, { key });
      await this.resetTo("HEAD", []);
      await this.bump(candidate);
    }
    log.event("upgrader", "handoff", `tests broke on ${key}; handing the fix to Tirion`, { key });
    let last = test;
    for (let attempt = 1; attempt <= config.maxTirionAttempts; attempt++) {
      const prompt = testFailurePrompt({ pkg: candidate.name, from: candidate.from, to: candidate.to, appSubdir: config.appSubdir, testOutput: last.output });
      const tirion = await this.runTirion(prompt, `attempt ${attempt}/${config.maxTirionAttempts} for ${key}`, key);
      if (!tirion.ran) {
        return { needed: true, passed: false, attempts: attempt - 1, changedFiles: [], note: `Tirion could not run: ${tirion.reason}` };
      }
      if (!tirion.changed) {
        log.info("tirion", `Tirion changed nothing on attempt ${attempt} for ${key}; the tests are not run again`, { key });
        continue;
      }
      const guard = await this.guardTirionChange(candidate);
      if (guard) {
        log.event("verifier", "rejected", `rejected Tirion's change: ${guard}`, { key });
        await this.resetTo("HEAD", []);
        await this.bump(candidate);
        continue;
      }
      last = await this.runTests("verifier", `tests after Tirion attempt ${attempt}`);
      if (last.passed) {
        const changedFiles = await this.changedFiles();
        return { needed: true, passed: true, attempts: attempt, changedFiles, note: `Tirion fixed the code in ${attempt} attempt(s)` };
      }
    }
    return { needed: true, passed: false, attempts: config.maxTirionAttempts, changedFiles: [], note: `tests still fail after ${config.maxTirionAttempts} Tirion attempt(s): ${failureSummary(last.output)}` };
  }

  /**
   * Runs Tirion once. When it exits non-zero without timing out and changed nothing, it could not run
   * at all (usage or rate limit, auth, crash): that is no fix attempt. The step waits (15 min, then
   * 30 min) and tries again, until the next wait would end past the shift's deadline.
   */
  private async runTirion(prompt: string, label: string, key: string): Promise<TirionRun> {
    const { config, log, tirion } = this.deps;
    for (let failures = 0; ; failures++) {
      const before = await this.worktreeState();
      const timeoutMs = this.timeLeft(config.tirionTimeoutMs, MIN_TIRION_MS);
      const run = await this.beating(`Tirion is working on ${label}`, tirion.fix(config.workDir, prompt, timeoutMs));
      log.event("tirion", "tirion_run", `${label}: ${tirionOutcome(run)}`, { key, answer: tail(run.stdout, 1500), stderr: tail(run.stderr, 1500) });
      const changed = (await this.worktreeState()) !== before;
      if (run.code === 0 || run.timedOut || changed) return { ran: true, run, changed };
      const reason = tail(run.stderr || run.stdout, 600) || `exit ${run.code}`;
      const wait = TIRION_RETRY_WAITS_MS[Math.min(failures, TIRION_RETRY_WAITS_MS.length - 1)] ?? 0;
      const giveUp = this.now() + wait >= this.deps.deadline;
      log.event(
        "tirion",
        "tirion_unavailable",
        giveUp
          ? `Tirion could not run for ${label}, and the shift ends before another try: ${reason}`
          : `Tirion could not run for ${label}; trying again in ${wait / MINUTE} min: ${reason}`,
        { key, exitCode: run.code, stderr: reason, retryInMinutes: giveUp ? null : wait / MINUTE }
      );
      if (giveUp) return { ran: false, reason };
      await this.pause(wait, `Tirion could not run; ${label} is tried again at ${new Date(this.now() + wait).toISOString()}`);
    }
  }

  /** The crew only trusts a fix that keeps the upgrade and keeps every test. */
  private async guardTirionChange(candidate: UpgradeCandidate): Promise<string | undefined> {
    const spec = this.declaredSpec(candidate.name) ?? "";
    if (!spec.includes(candidate.to)) return `${candidate.name} is no longer at ${candidate.to} (package.json says "${spec}")`;
    const deleted = (await this.git(["diff", "--name-only", "--diff-filter=D", "HEAD"])).stdout.trim();
    if (deleted) return `it deleted files: ${deleted.split("\n").join(", ")}`;
    return undefined;
  }

  private async openPullRequest(candidate: UpgradeCandidate, fix: FixResult): Promise<PrResult> {
    const { config, log } = this.deps;
    const key = upgradeKey(candidate);
    if (!fix.passed) {
      log.event("upgrader", "gave_up", `giving up on ${key}: ${fix.note}`, { key });
      return { opened: false, number: null, url: null, reason: fix.note };
    }
    if ((await this.git(["status", "--porcelain"])).stdout.trim() !== "") {
      await this.git(["add", "-A"]);
      await this.git(["commit", "-m", prTitle(candidate), "-m", `Night Shift: ${candidate.bump} upgrade. ${fix.note}.`]);
    }
    if (!config.publish) {
      log.info("upgrader", `committed ${key} on local branch ${branchName(candidate)}; publishing is off (NIGHTSHIFT_PUBLISH=0)`);
      return { opened: false, number: null, url: null, reason: "publishing is off" };
    }
    try {
      return await this.publish(candidate, fix);
    } catch (error) {
      const reason = `could not open a pull request: ${errorText(error)}`;
      log.event("upgrader", "error", `${key}: ${reason}`, { key });
      return { opened: false, number: null, url: null, reason, error: reason };
    }
  }

  private async publish(candidate: UpgradeCandidate, fix: FixResult): Promise<PrResult> {
    const { config, crew, log } = this.deps;
    const key = upgradeKey(candidate);
    const branch = branchName(candidate);
    const pushed = await this.push(branch);
    const existing = await this.gh(["pr", "list", "--repo", config.githubRepo, "--head", branch, "--state", "open", "--json", "number,url"]);
    const found = (JSON.parse(existing.stdout || "[]") as { number: number; url: string }[])[0];
    if (found) {
      log.info("upgrader", `pull request #${found.number} already open for ${key}: ${found.url}`);
      return { opened: true, number: found.number, url: found.url, reason: "already open", ...pushed };
    }
    const title = prTitle(candidate);
    const fallbackBody = [
      `Night Shift upgraded **${candidate.name}** from \`${candidate.from}\` to \`${candidate.to}\` (${candidate.bump}).`,
      "",
      fix.needed ? `The upgrade broke the tests. Tirion changed: ${fix.changedFiles.join(", ") || "(see diff)"}. ${fix.note}.` : "Tests passed with no code changes.",
      "",
      "This pull request merges only after the tests and the SonarQube quality gate pass."
    ].join("\n");
    const body = await crew.ask("upgrader", `Upgrade: ${title}\nBump: ${candidate.bump}\nCode fix: ${fix.note}\nFiles changed by Tirion: ${fix.changedFiles.join(", ") || "none"}`, fallbackBody);
    const created = await this.gh(["pr", "create", "--repo", config.githubRepo, "--base", config.baseBranch, "--head", branch, "--title", title, "--body", `${body}\n\n---\n_Opened by Night Shift (Omega agents, code fixes by Tirion)._`]);
    const url = created.stdout.trim().split("\n").pop() ?? "";
    const number = Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? Number.NaN);
    if (!Number.isInteger(number)) throw new Error(`gh pr create gave no pull request URL: ${tail(created.stdout, 300)}`);
    log.event("upgrader", "pr_opened", `opened #${number} for ${key}: ${url}; handing it to the verifier`, { key, number, url });
    return { opened: true, number, url, reason: "opened", ...pushed };
  }

  // ---------------------------------------------------------------- verifier

  private async verify(candidate: UpgradeCandidate, pr: PrResult): Promise<VerifyResult> {
    if (pr.error) return failedVerify(pr.error);
    if (!pr.opened || pr.number === null) {
      const outcome: Outcome = pr.reason === "publishing is off" ? "committed_locally" : "gave_up";
      return { outcome, gate: "not run", sonarFixAttempts: 0, sonarChangedFiles: [], verdict: pr.reason };
    }
    const progress: SonarProgress = { attempts: 0, files: [] };
    try {
      return await this.verifyPullRequest(candidate, { ...pr, number: pr.number }, progress);
    } catch (error) {
      const verdict = `verifying #${pr.number} stopped on an error: ${errorText(error)}`;
      this.deps.log.event("verifier", "error", `${upgradeKey(candidate)}: ${verdict}`, { key: upgradeKey(candidate) });
      return failedVerify(verdict, progress);
    }
  }

  private async verifyPullRequest(candidate: UpgradeCandidate, pr: PrResult & { number: number }, progress: SonarProgress): Promise<VerifyResult> {
    const { config, crew, log } = this.deps;
    const key = upgradeKey(candidate);
    const first = await this.gateFor(pr.number, pr.head, pr.pushedAt);
    const gate = await this.sonarFixLoop(candidate, pr.number, first, progress);
    const mergeable = gate.status === "OK";
    const fallback = mergeable
      ? `Tests pass and the SonarQube quality gate passed on #${pr.number}. ${config.autoMerge ? "Merging." : "Ready for a human to approve."}`
      : `Not merging #${pr.number}: SonarQube gate is ${gate.status} (${gate.detail}${gate.failedConditions.length ? `; ${gate.failedConditions.join("; ")}` : ""}).`;
    const verdict = await crew.ask("verifier", `Upgrade ${key}, pull request #${pr.number}.\nTests: passed.\nSonarQube gate: ${gate.status} — ${gate.detail}. ${gate.failedConditions.join("; ")}\nAuto-merge enabled: ${config.autoMerge}`, fallback);
    let outcome: Outcome = "pr_waiting";
    if (mergeable && config.autoMerge) {
      await this.gh(["pr", "merge", String(pr.number), "--repo", config.githubRepo, "--squash", "--delete-branch"]);
      outcome = "merged";
    } else {
      // A missing comment is no reason to fail the upgrade.
      await this.gh(["pr", "comment", String(pr.number), "--repo", config.githubRepo, "--body", `**Night Shift verifier:** ${verdict}`]).catch((error: unknown) =>
        log.info("verifier", `could not comment on #${pr.number}: ${errorText(error)}`, { key })
      );
    }
    log.event("verifier", "verdict", `#${pr.number} ${key}: gate ${gate.status}, ${outcome === "merged" ? "merged" : "left open"}. ${verdict}`, { key });
    return { outcome, gate: gate.status, sonarFixAttempts: progress.attempts, sonarChangedFiles: progress.files, verdict };
  }

  /** While the gate fails, hands SonarQube's issues to Tirion, commits and pushes a fix that keeps the tests, and reads the gate again. */
  private async sonarFixLoop(candidate: UpgradeCandidate, pr: number, first: GateResult, progress: SonarProgress): Promise<GateResult> {
    const { config, log, sonar } = this.deps;
    const key = upgradeKey(candidate);
    let gate = first;
    while (gate.status === "ERROR" && progress.attempts < config.maxTirionAttempts) {
      const issues = await sonar.openIssues(pr);
      log.event("verifier", "handoff", `SonarQube gate failed on #${pr} (${gate.failedConditions.join("; ") || "no conditions listed"}); handing ${issues.length} issues to Tirion`, { key });
      const prompt = sonarIssuesPrompt({ pkg: candidate.name, to: candidate.to, appSubdir: config.appSubdir, issues, failedConditions: gate.failedConditions });
      const tirion = await this.runTirion(prompt, `SonarQube fix attempt ${progress.attempts + 1} for #${pr}`, key);
      if (!tirion.ran) return gate;
      progress.attempts++;
      if (!tirion.changed) {
        log.info("verifier", `Tirion changed nothing for the SonarQube issues on #${pr}; stopping the SonarQube fixes`, { key });
        return gate;
      }
      const files = await this.changedFiles();
      const tests = await this.runTests("verifier", `tests after the SonarQube fix on #${pr}`);
      if (!tests.passed || (await this.guardTirionChange(candidate))) {
        await this.resetTo("HEAD", []);
        log.event("verifier", "rejected", `discarded the SonarQube fix for #${pr}: it broke the tests or the upgrade`, { key });
        return gate;
      }
      await this.git(["add", "-A"]);
      await this.git(["commit", "-m", `fix: address SonarQube findings on ${key}`]);
      const pushed = await this.push(branchName(candidate));
      progress.files.push(...files.filter((file) => !progress.files.includes(file)));
      gate = await this.gateFor(pr, pushed.head, pushed.pushedAt);
    }
    return gate;
  }

  /**
   * Reads the gate for the commit just pushed: first waits until SonarQube has analysed it, so an old
   * ERROR is not read back. Both waits stop at the gate timeout or the shift's deadline.
   */
  private async gateFor(pr: number, head: string | undefined, pushedAt: number | undefined): Promise<GateResult> {
    const { config, log, sonar } = this.deps;
    const budget = this.timeLeft(config.sonar.gateTimeoutMs, MIN_GATE_MS);
    if (head !== undefined) {
      const analysed = await this.beating(`waiting for SonarQube to analyse #${pr}`, sonar.waitForAnalysis(pr, head, pushedAt ?? this.now(), budget));
      if (!analysed) {
        const detail = `SonarQube had not analysed ${head.slice(0, 8)} after ${Math.round(budget / MINUTE)} min`;
        log.info("verifier", `SonarQube on #${pr}: ${detail}`);
        return { status: "PENDING", detail, failedConditions: [] };
      }
    }
    let polls = 0;
    const onPoll = (result: GateResult): void => {
      polls++;
      if (polls === 1 || result.status !== "PENDING") log.info("verifier", `SonarQube on #${pr}: ${result.status} (${result.detail})`);
    };
    return this.beating(`waiting for the SonarQube gate on #${pr}`, sonar.waitForGate(pr, onPoll, budget));
  }

  // ---------------------------------------------------------------- helpers

  private git(args: readonly string[]) {
    return mustExec(this.deps.exec, "git", args, { cwd: this.deps.config.workDir, timeoutMs: GIT_TIMEOUT_MS });
  }

  private gh(args: readonly string[]): Promise<ExecResult> {
    return this.network("gh", args, this.deps.config.workDir, GH_TIMEOUT_MS);
  }

  /** A command that talks to the network: up to 3 tries, 10 s and 30 s apart, before it counts as failed. */
  private network(command: string, args: readonly string[], cwd: string, timeoutMs: number): Promise<ExecResult> {
    const label = `${command} ${args.slice(0, 2).join(" ")}`;
    return withRetries(() => mustExec(this.deps.exec, command, args, { cwd, timeoutMs }), {
      sleep: this.sleep,
      onRetry: (error, waitMs) =>
        this.deps.log.event("shift", "retry", `${label} failed; trying again in ${waitMs / 1000} s: ${errorText(error)}`, {
          command: label,
          waitSeconds: waitMs / 1000,
          error: tail(errorText(error), 600)
        })
    });
  }

  private async push(branch: string): Promise<{ head: string; pushedAt: number }> {
    await this.network("git", ["push", "--force-with-lease", "origin", `HEAD:${branch}`], this.deps.config.workDir, GIT_TIMEOUT_MS);
    const head = (await this.git(["rev-parse", "HEAD"])).stdout.trim();
    return { head, pushedAt: this.now() };
  }

  /** The clone belongs to the crew, so it can be reset hard without touching anyone's work. */
  private async resetTo(ref: string, checkout: readonly string[]): Promise<void> {
    if (ref.startsWith("origin/")) await this.network("git", ["fetch", "--prune", "origin"], this.deps.config.workDir, GIT_TIMEOUT_MS);
    await this.git(["reset", "--hard"]);
    await this.git(["clean", "-fd"]);
    if (checkout.length > 0) await this.git([...checkout, ref]);
    else await this.git(["reset", "--hard", ref]);
  }

  /** A git command killed mid-way leaves `index.lock`, and every later git command fails. The shift lock means no git runs now. */
  private clearStaleGitLock(role: Role): void {
    const lock = join(this.deps.config.workDir, ".git", "index.lock");
    if (!existsSync(lock)) return;
    rmSync(lock, { force: true });
    this.deps.log.event(role, "git_lock_removed", `removed ${lock}, left behind by an interrupted git command`, { path: lock });
  }

  private async npmInstallClean(): Promise<void> {
    await this.network("npm", ["ci", "--no-audit", "--no-fund"], this.appDir, NPM_TIMEOUT_MS);
  }

  private async changedFiles(): Promise<string[]> {
    const out = (await this.git(["status", "--porcelain"])).stdout;
    return out
      .split("\n")
      .map((line) => line.slice(3).trim())
      .filter((file) => file !== "" && !file.endsWith("package.json") && !file.endsWith("package-lock.json"));
  }

  /** What the work tree looks like now, to tell whether Tirion changed anything. */
  private async worktreeState(): Promise<string> {
    const status = await this.git(["status", "--porcelain"]);
    const diff = await this.git(["diff", "HEAD"]);
    return `${status.stdout}\n${diff.stdout}`;
  }

  /** `capMs`, cut down to the time left before the shift's deadline, but never below `minMs`. */
  private timeLeft(capMs: number, minMs: number): number {
    return Math.min(capMs, Math.max(minMs, this.deps.deadline - this.now()));
  }

  /** Awaits long work, logging a `heartbeat` every 15 minutes so a stall or crash time is visible. */
  private async beating<T>(what: string, work: Promise<T>): Promise<T> {
    const timer = setInterval(() => this.deps.log.event("shift", "heartbeat", `on shift, still ${what}`), HEARTBEAT_MS);
    timer.unref();
    try {
      return await work;
    } finally {
      clearInterval(timer);
    }
  }

  /** Sleeps `ms` inside a step, logging a `heartbeat` every 15 minutes. */
  private async pause(ms: number, what: string): Promise<void> {
    for (let left = ms; left > 0; ) {
      const chunk = Math.min(HEARTBEAT_MS, left);
      await this.sleep(chunk);
      left -= chunk;
      if (left > 0) this.deps.log.event("shift", "heartbeat", `on shift, waiting: ${what}`);
    }
  }

  private manifest(): PackageManifest {
    return JSON.parse(readFileSync(join(this.appDir, "package.json"), "utf8")) as PackageManifest;
  }

  private declaredSpec(name: string): string | undefined {
    const manifest = this.manifest();
    return manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];
  }
}

function resultOf<T>(receipt: OmegaDurableTaskEpochReceipt, stepId: string): T | undefined {
  const step = receipt.steps.find((s) => s.stepId === stepId && s.status === "succeeded");
  return step?.result as unknown as T | undefined;
}

/** One upgrade's summary from its epoch receipt; a failed step makes the outcome `failed` with the step's error as the reason. */
function summarize(candidate: UpgradeCandidate, receipt: OmegaDurableTaskEpochReceipt, minutes: number): UpgradeSummary {
  const failed = receipt.steps.find((s) => s.status === "failed");
  const test = resultOf<TestResult>(receipt, "test");
  const fix = resultOf<FixResult>(receipt, "tirion-fix");
  const pr = resultOf<PrResult>(receipt, "open-pr");
  const verify = failed
    ? failedVerify(`the ${failed.stepId} step failed: ${failed.error ?? "no error recorded"}`)
    : (resultOf<VerifyResult>(receipt, "verify-gate") ?? failedVerify("the verify-gate step left no result"));
  return {
    ...candidate,
    key: upgradeKey(candidate),
    outcome: verify.outcome,
    gate: verify.gate,
    prUrl: pr?.url ?? null,
    tirionAttempts: fix?.attempts ?? 0,
    testsPassed: fix?.passed ?? false,
    verdict: verify.verdict,
    failure: test && !test.passed ? failureSummary(test.output) : null,
    changedFiles: fix?.changedFiles ?? [],
    sonarFixAttempts: verify.sonarFixAttempts,
    // Journals written before this field existed have no list.
    sonarChangedFiles: verify.sonarChangedFiles ?? [],
    prNumber: pr?.number ?? null,
    minutes
  };
}

function failedVerify(verdict: string, { attempts = 0, files = [] }: Partial<SonarProgress> = {}): VerifyResult {
  return { outcome: "failed", gate: "not recorded", sonarFixAttempts: attempts, sonarChangedFiles: files, verdict };
}

function prTitle(candidate: UpgradeCandidate): string {
  return `chore(deps): bump ${candidate.name} from ${candidate.from} to ${candidate.to}`;
}

function testFailure(result: ExecResult): string {
  return result.timedOut ? "timed out" : `failed (exit ${result.code})`;
}

function tirionOutcome(run: { code: number; timedOut: boolean; stderr: string }): string {
  if (run.timedOut) return "timed out";
  if (run.code === 0) return "finished";
  const reason = run.stderr.trim().split("\n").find((line) => line.trim() !== "") ?? "no error output";
  return `failed (exit ${run.code}): ${reason.slice(0, 300)}`;
}

/** The lines of a test run that say what failed, not the stack trace around them. */
export function failureSummary(output: string): string {
  const telling = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(not ok|✖)|Error\b|^(expected|actual)\b/i.test(line) && !line.startsWith("at "));
  const unique = [...new Set(telling)].slice(0, 4).join(" | ");
  return (unique || tail(output, 300)).slice(0, 500);
}

function riskLine(candidate: UpgradeCandidate): string {
  if (candidate.bump === "major") return "major version, expect breaking API changes; tests and Tirion will tell";
  if (candidate.bump === "minor") return "minor version, new features, should be backwards compatible";
  return "patch version, bug fixes only, low risk";
}

export function describeOutcome(summary: Pick<UpgradeSummary, "outcome" | "gate" | "prUrl" | "tirionAttempts" | "verdict">): string {
  const tirion = summary.tirionAttempts > 0 ? `, Tirion fixed code in ${summary.tirionAttempts} attempt(s)` : "";
  switch (summary.outcome) {
    case "merged":
      return `merged after SonarQube gate ${summary.gate}${tirion}`;
    case "pr_waiting":
      return `pull request waiting for approval (${summary.prUrl ?? "?"}), SonarQube gate ${summary.gate}${tirion}`;
    case "committed_locally":
      return `committed on a local branch, not published${tirion}`;
    case "gave_up":
      return `gave up: ${summary.verdict}`;
    case "failed":
      return `stopped by an error: ${summary.verdict}`;
  }
}
