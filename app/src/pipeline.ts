import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  planOmegaDurableTaskRecovery,
  runOmegaDurableTaskEpoch,
  type JsonValue,
  type OmegaDurableTaskEpochReceipt,
  type OmegaDurableTaskJournalStore,
  type OmegaDurableTaskStepDefinition,
  type OmegaDurableTaskStepHandlerContext
} from "@future-agi/omega-core";
import type { NightConfig } from "./config.js";
import type { CrewVoice } from "./crew.js";
import { mustExec, tail, type Exec } from "./exec.js";
import type { NightLog, Role } from "./log.js";
import type { GateResult, SonarClient } from "./sonar.js";
import { sonarIssuesPrompt, testFailurePrompt, type TirionWorker } from "./tirion.js";
import {
  branchName,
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

export interface PipelineDeps {
  readonly config: NightConfig;
  readonly exec: Exec;
  readonly log: NightLog;
  readonly crew: CrewVoice;
  readonly tirion: TirionWorker;
  readonly sonar: SonarClient;
  readonly journal: OmegaDurableTaskJournalStore;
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
};
export type Outcome = "merged" | "pr_waiting" | "committed_locally" | "gave_up";
export type VerifyResult = {
  readonly outcome: Outcome;
  readonly gate: string;
  readonly sonarFixAttempts: number;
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
  readonly prNumber: number | null;
  /** Wall-clock minutes from the `prepare` step starting to the `verify-gate` step finishing. */
  readonly minutes: number;
};

type Handler = (ctx: OmegaDurableTaskStepHandlerContext) => Promise<unknown>;

/** The crew's work for one shift, as Omega durable-task epochs that survive a crash. */
export class NightPipeline {
  private readonly appDir: string;

  constructor(private readonly deps: PipelineDeps) {
    this.appDir = join(deps.config.workDir, deps.config.appSubdir);
  }

  /** Scout: sync the clone, find outdated packages and pick tonight's upgrades. Epoch `cycle-<n>`. */
  async scanCycle(cycle: number): Promise<UpgradePlan> {
    const epochId = `cycle-${cycle}`;
    const receipt = await this.runEpoch(epochId, "scout", [
      this.step("sync", async () => this.sync()),
      this.step("scan", async () => this.scan()),
      this.step("plan", async (ctx) => this.plan(ctx.priorResults.scan as unknown as OutdatedPackage[], epochId))
    ]);
    return resultOf<UpgradePlan & { notes: string }>(receipt, "plan");
  }

  /** Upgrader → Tirion → Verifier for one package. Epoch `upgrade-<name>@<version>`, six steps. */
  async upgrade(candidate: UpgradeCandidate): Promise<UpgradeSummary> {
    const key = upgradeKey(candidate);
    const prior = (ctx: OmegaDurableTaskStepHandlerContext) => ctx.priorResults as unknown as Record<string, never>;
    const epochId = `upgrade-${key}`;
    const startedAt = Date.now();
    const receipt = await this.runEpoch(epochId, "upgrader", [
      this.step("prepare", async () => this.prepareBranch(candidate)),
      this.step("bump", async () => this.bump(candidate)),
      this.step("test", async () => this.runTests("upgrader", `tests after bumping ${key}`)),
      this.step("tirion-fix", async (ctx) => this.fixWithTirion(candidate, prior(ctx).test as TestResult)),
      this.step("open-pr", async (ctx) => this.openPullRequest(candidate, prior(ctx)["tirion-fix"] as FixResult)),
      this.step("verify-gate", async (ctx) => this.verify(candidate, prior(ctx)["open-pr"] as PrResult))
    ]);
    const test = resultOf<TestResult>(receipt, "test");
    const fix = resultOf<FixResult>(receipt, "tirion-fix");
    const pr = resultOf<PrResult>(receipt, "open-pr");
    const verify = resultOf<VerifyResult>(receipt, "verify-gate");
    const summary: UpgradeSummary = {
      ...candidate,
      key,
      outcome: verify.outcome,
      gate: verify.gate,
      prUrl: pr.url,
      tirionAttempts: fix.attempts,
      testsPassed: fix.passed,
      verdict: verify.verdict,
      failure: test.passed ? null : failureSummary(test.output),
      changedFiles: fix.changedFiles,
      sonarFixAttempts: verify.sonarFixAttempts,
      prNumber: pr.number,
      minutes: await this.minutesSpent(epochId, startedAt)
    };
    this.deps.log.event("verifier", "upgrade_result", `${key}: ${describeOutcome(summary)}`, summary);
    return summary;
  }

  /** Upgrades already finished in an earlier epoch, read back from the journal. */
  async handledUpgrades(): Promise<Set<string>> {
    const records = await this.deps.journal.list({ taskId: TASK_ID, status: "succeeded" });
    return new Set(
      records
        .filter((record) => record.stepId === "verify-gate" && record.epochId.startsWith("upgrade-"))
        .map((record) => record.epochId.slice("upgrade-".length))
    );
  }

  // ---------------------------------------------------------------- durable plumbing

  /**
   * Minutes from `prepare` starting to `verify-gate` finishing, read from the journal so an upgrade
   * resumed after a crash counts from its first start. Falls back to this process's own clock.
   */
  private async minutesSpent(epochId: string, fallbackStart: number): Promise<number> {
    const records = await this.deps.journal.list({ taskId: TASK_ID, epochId });
    const started = records.find((r) => r.stepId === "prepare")?.createdAt;
    const finished = records.find((r) => r.stepId === "verify-gate" && r.status === "succeeded")?.updatedAt;
    const from = started ? Date.parse(started) : fallbackStart;
    const to = finished ? Date.parse(finished) : Date.now();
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
    } else if (done > 0 || recovery.startedStepIds.length > 0) {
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
    const receipt = await runOmegaDurableTaskEpoch({
      taskId: TASK_ID,
      epochId,
      steps,
      journal,
      takeOverStepIds: recovery.startedStepIds,
      claimLeaseMs: 3 * 60 * 60 * 1000
    });
    if (receipt.status !== "succeeded") {
      const failed = receipt.steps.find((s) => s.status === "failed");
      throw new Error(`${epochId} stopped at ${failed?.stepId ?? "?"}: ${failed?.error ?? receipt.summary}`);
    }
    return receipt;
  }

  // ---------------------------------------------------------------- scout

  private async sync(): Promise<{ commit: string }> {
    const { config, exec } = this.deps;
    const clone = await exec("git", ["rev-parse", "--is-inside-work-tree"], { cwd: config.workDir });
    if (clone.code !== 0) {
      this.deps.log.info("scout", `cloning ${config.repoUrl} into ${config.workDir}`);
      await mustExec(exec, "git", ["clone", config.repoUrl, config.workDir], { cwd: join(config.workDir, "..") });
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
    const result = await this.deps.exec("npm", ["outdated", "--json"], { cwd: this.appDir, timeoutMs: 5 * 60_000 });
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
    await mustExec(this.deps.exec, "npm", args, { cwd: this.appDir, timeoutMs: 10 * 60_000 });
    const spec = this.declaredSpec(candidate.name) ?? "?";
    this.deps.log.info("upgrader", `bumped ${candidate.name} ${candidate.from} → ${candidate.to} (package.json now says ${spec})`);
    return { spec };
  }

  private async runTests(role: Role, label: string): Promise<TestResult> {
    const result = await this.deps.exec("npm", ["test"], { cwd: this.appDir, timeoutMs: this.deps.config.testTimeoutMs });
    const passed = result.code === 0 && !result.timedOut;
    const output = tail(`${result.stdout}\n${result.stderr}`, 6000);
    this.deps.log.event(role, "tests", `${label}: ${passed ? "passed" : result.timedOut ? "timed out" : `failed (exit ${result.code})`}`);
    return { passed, output };
  }

  private async fixWithTirion(candidate: UpgradeCandidate, test: TestResult): Promise<FixResult> {
    if (test.passed) return { needed: false, passed: true, attempts: 0, changedFiles: [], note: "tests passed without code changes" };
    const { config, log, tirion } = this.deps;
    log.event("upgrader", "handoff", `tests broke on ${upgradeKey(candidate)}; handing the fix to Tirion`);
    let last = test;
    for (let attempt = 1; attempt <= config.maxTirionAttempts; attempt++) {
      const prompt = testFailurePrompt({ pkg: candidate.name, from: candidate.from, to: candidate.to, appSubdir: config.appSubdir, testOutput: last.output });
      const run = await tirion.fix(config.workDir, prompt);
      log.event("tirion", "tirion_run", `attempt ${attempt}/${config.maxTirionAttempts} for ${upgradeKey(candidate)}: ${tirionOutcome(run)}`, {
        answer: tail(run.stdout, 1500),
        stderr: tail(run.stderr, 1500)
      });
      const guard = await this.guardTirionChange(candidate);
      if (guard) {
        log.event("verifier", "rejected", `rejected Tirion's change: ${guard}`);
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

  /** The crew only trusts a fix that keeps the upgrade and keeps every test. */
  private async guardTirionChange(candidate: UpgradeCandidate): Promise<string | undefined> {
    const spec = this.declaredSpec(candidate.name) ?? "";
    if (!spec.includes(candidate.to)) return `${candidate.name} is no longer at ${candidate.to} (package.json says "${spec}")`;
    const deleted = (await this.git(["diff", "--name-only", "--diff-filter=D", "HEAD"])).stdout.trim();
    if (deleted) return `it deleted files: ${deleted.split("\n").join(", ")}`;
    return undefined;
  }

  private async openPullRequest(candidate: UpgradeCandidate, fix: FixResult): Promise<PrResult> {
    const { config, crew, exec, log } = this.deps;
    const key = upgradeKey(candidate);
    if (!fix.passed) {
      log.event("upgrader", "gave_up", `giving up on ${key}: ${fix.note}`);
      return { opened: false, number: null, url: null, reason: fix.note };
    }
    const branch = branchName(candidate);
    const title = `chore(deps): bump ${candidate.name} from ${candidate.from} to ${candidate.to}`;
    if ((await this.git(["status", "--porcelain"])).stdout.trim() !== "") {
      await this.git(["add", "-A"]);
      await this.git(["commit", "-m", title, "-m", `Night Shift: ${candidate.bump} upgrade. ${fix.note}.`]);
    }
    if (!config.publish) {
      log.info("upgrader", `committed ${key} on local branch ${branch}; publishing is off (NIGHTSHIFT_PUBLISH=0)`);
      return { opened: false, number: null, url: null, reason: "publishing is off" };
    }
    await this.git(["push", "--force-with-lease", "origin", `${branch}:${branch}`]);
    const existing = await mustExec(exec, "gh", ["pr", "list", "--repo", config.githubRepo, "--head", branch, "--state", "open", "--json", "number,url"], { cwd: config.workDir });
    const found = (JSON.parse(existing.stdout || "[]") as { number: number; url: string }[])[0];
    if (found) {
      log.info("upgrader", `pull request #${found.number} already open for ${key}: ${found.url}`);
      return { opened: true, number: found.number, url: found.url, reason: "already open" };
    }
    const fallbackBody = [
      `Night Shift upgraded **${candidate.name}** from \`${candidate.from}\` to \`${candidate.to}\` (${candidate.bump}).`,
      "",
      fix.needed ? `The upgrade broke the tests. Tirion changed: ${fix.changedFiles.join(", ") || "(see diff)"}. ${fix.note}.` : "Tests passed with no code changes.",
      "",
      "This pull request merges only after the tests and the SonarQube quality gate pass."
    ].join("\n");
    const body = await crew.ask("upgrader", `Upgrade: ${title}\nBump: ${candidate.bump}\nCode fix: ${fix.note}\nFiles changed by Tirion: ${fix.changedFiles.join(", ") || "none"}`, fallbackBody);
    const created = await mustExec(exec, "gh", ["pr", "create", "--repo", config.githubRepo, "--base", config.baseBranch, "--head", branch, "--title", title, "--body", `${body}\n\n---\n_Opened by Night Shift (Omega agents, code fixes by Tirion)._`], { cwd: config.workDir });
    const url = created.stdout.trim().split("\n").pop() ?? "";
    const number = Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? Number.NaN);
    if (!Number.isInteger(number)) throw new Error(`gh pr create gave no pull request URL: ${tail(created.stdout, 300)}`);
    log.event("upgrader", "pr_opened", `opened #${number} for ${key}: ${url}; handing it to the verifier`, { number, url });
    return { opened: true, number, url, reason: "opened" };
  }

  // ---------------------------------------------------------------- verifier

  private async verify(candidate: UpgradeCandidate, pr: PrResult): Promise<VerifyResult> {
    const { config, crew, log, sonar } = this.deps;
    const key = upgradeKey(candidate);
    if (!pr.opened || pr.number === null) {
      const outcome: Outcome = pr.reason === "publishing is off" ? "committed_locally" : "gave_up";
      return { outcome, gate: "not run", sonarFixAttempts: 0, verdict: pr.reason };
    }
    let gate = await this.waitForGate(pr.number);
    let sonarFixAttempts = 0;
    while (gate.status === "ERROR" && sonarFixAttempts < config.maxTirionAttempts) {
      sonarFixAttempts++;
      const issues = await sonar.openIssues(pr.number);
      log.event("verifier", "handoff", `SonarQube gate failed on #${pr.number} (${gate.failedConditions.join("; ") || "no conditions listed"}); handing ${issues.length} issues to Tirion`);
      const run = await this.deps.tirion.fix(config.workDir, sonarIssuesPrompt({ pkg: candidate.name, to: candidate.to, appSubdir: config.appSubdir, issues, failedConditions: gate.failedConditions }));
      log.event("tirion", "tirion_run", `SonarQube fix attempt ${sonarFixAttempts} for #${pr.number}: ${tirionOutcome(run)}`, {
        answer: tail(run.stdout, 1500),
        stderr: tail(run.stderr, 1500)
      });
      const tests = await this.runTests("verifier", `tests after the SonarQube fix on #${pr.number}`);
      if (!tests.passed || (await this.guardTirionChange(candidate))) {
        await this.resetTo("HEAD", []);
        log.event("verifier", "rejected", `discarded the SonarQube fix for #${pr.number}: it broke the tests or the upgrade`);
        break;
      }
      await this.git(["add", "-A"]);
      await this.git(["commit", "-m", `fix: address SonarQube findings on ${key}`]);
      await this.git(["push", "--force-with-lease", "origin", `HEAD:${branchName(candidate)}`]);
      gate = await this.waitForGate(pr.number);
    }

    const mergeable = gate.status === "OK";
    const fallback = mergeable
      ? `Tests pass and the SonarQube quality gate passed on #${pr.number}. ${config.autoMerge ? "Merging." : "Ready for a human to approve."}`
      : `Not merging #${pr.number}: SonarQube gate is ${gate.status} (${gate.detail}${gate.failedConditions.length ? `; ${gate.failedConditions.join("; ")}` : ""}).`;
    const verdict = await crew.ask("verifier", `Upgrade ${key}, pull request #${pr.number}.\nTests: passed.\nSonarQube gate: ${gate.status} — ${gate.detail}. ${gate.failedConditions.join("; ")}\nAuto-merge enabled: ${config.autoMerge}`, fallback);
    let outcome: Outcome = "pr_waiting";
    if (mergeable && config.autoMerge) {
      await mustExec(this.deps.exec, "gh", ["pr", "merge", String(pr.number), "--repo", config.githubRepo, "--squash", "--delete-branch"], { cwd: config.workDir });
      outcome = "merged";
    } else {
      await this.deps.exec("gh", ["pr", "comment", String(pr.number), "--repo", config.githubRepo, "--body", `**Night Shift verifier:** ${verdict}`], { cwd: config.workDir });
    }
    log.event("verifier", "verdict", `#${pr.number} ${key}: gate ${gate.status}, ${outcome === "merged" ? "merged" : "left open"}. ${verdict}`);
    return { outcome, gate: gate.status, sonarFixAttempts, verdict };
  }

  private async waitForGate(pr: number): Promise<GateResult> {
    let polls = 0;
    const gate = await this.deps.sonar.waitForGate(pr, (result) => {
      polls++;
      if (polls === 1 || result.status !== "PENDING") this.deps.log.info("verifier", `SonarQube on #${pr}: ${result.status} (${result.detail})`);
    });
    return gate;
  }

  // ---------------------------------------------------------------- helpers

  private git(args: readonly string[]) {
    return mustExec(this.deps.exec, "git", args, { cwd: this.deps.config.workDir, timeoutMs: 5 * 60_000 });
  }

  /** The clone belongs to the crew, so it can be reset hard without touching anyone's work. */
  private async resetTo(ref: string, checkout: readonly string[]): Promise<void> {
    if (ref.startsWith("origin/")) await this.git(["fetch", "--prune", "origin"]);
    await this.git(["reset", "--hard"]);
    await this.git(["clean", "-fd"]);
    if (checkout.length > 0) await this.git([...checkout, ref]);
    else await this.git(["reset", "--hard", ref]);
  }

  private async npmInstallClean(): Promise<void> {
    await mustExec(this.deps.exec, "npm", ["ci", "--no-audit", "--no-fund"], { cwd: this.appDir, timeoutMs: 10 * 60_000 });
  }

  private async changedFiles(): Promise<string[]> {
    const out = (await this.git(["status", "--porcelain"])).stdout;
    return out
      .split("\n")
      .map((line) => line.slice(3).trim())
      .filter((file) => file !== "" && !file.endsWith("package.json") && !file.endsWith("package-lock.json"));
  }

  private manifest(): PackageManifest {
    return JSON.parse(readFileSync(join(this.appDir, "package.json"), "utf8")) as PackageManifest;
  }

  private declaredSpec(name: string): string | undefined {
    const manifest = this.manifest();
    return manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];
  }
}

function resultOf<T>(receipt: OmegaDurableTaskEpochReceipt, stepId: string): T {
  const step = receipt.steps.find((s) => s.stepId === stepId);
  if (!step || step.status !== "succeeded") throw new Error(`${receipt.epochId}: step ${stepId} has no result`);
  return step.result as unknown as T;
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

export function describeOutcome(summary: Pick<UpgradeSummary, "outcome" | "gate" | "prUrl" | "tirionAttempts">): string {
  const tirion = summary.tirionAttempts > 0 ? `, Tirion fixed code in ${summary.tirionAttempts} attempt(s)` : "";
  switch (summary.outcome) {
    case "merged":
      return `merged after SonarQube gate ${summary.gate}${tirion}`;
    case "pr_waiting":
      return `pull request waiting for approval (${summary.prUrl ?? "?"}), SonarQube gate ${summary.gate}${tirion}`;
    case "committed_locally":
      return `committed on a local branch, not published${tirion}`;
    case "gave_up":
      return `gave up, tests could not be made to pass`;
  }
}
