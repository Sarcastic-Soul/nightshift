import type { NightConfig } from "./config.js";
import { tail, type Exec, type ExecResult } from "./exec.js";

/**
 * Hands a code change to Tirion, headless. Every source edit the crew makes goes through here:
 * the crew itself only bumps versions and runs checks.
 */
export class TirionWorker {
  constructor(
    private readonly config: NightConfig,
    private readonly run: Exec
  ) {}

  /** `timeoutMs` lets the caller cut the run short near the end of the shift; never longer than the configured timeout. */
  async fix(cwd: string, task: string, timeoutMs: number = this.config.tirionTimeoutMs): Promise<ExecResult> {
    const args = [
      "-C",
      cwd,
      "--mode",
      "build",
      "--quiet",
      "--prompt-permission-mode",
      "allow-and-record",
      ...this.config.tirionArgs,
      "--prompt",
      task
    ];
    return this.run(this.config.tirionCommand, args, { cwd, timeoutMs: Math.min(timeoutMs, this.config.tirionTimeoutMs) });
  }
}

export function testFailurePrompt(input: {
  readonly pkg: string;
  readonly from: string;
  readonly to: string;
  readonly appSubdir: string;
  readonly testOutput: string;
}): string {
  return [
    `The npm package ${input.pkg} in ${input.appSubdir}/ was upgraded from ${input.from} to ${input.to}, and \`npm test\` now fails.`,
    `Fix the application code in ${input.appSubdir}/ so the tests pass with ${input.pkg}@${input.to}.`,
    "Rules: do not downgrade or pin the package back, do not delete or skip tests, do not weaken assertions, keep the change minimal, and do not commit.",
    "Test output (end):",
    "```",
    tail(input.testOutput, 4000),
    "```"
  ].join("\n");
}

export function sonarIssuesPrompt(input: {
  readonly pkg: string;
  readonly to: string;
  readonly appSubdir: string;
  readonly issues: readonly { rule: string; severity: string; message: string; file: string; line?: number }[];
  readonly failedConditions: readonly string[];
}): string {
  const lines = input.issues.map(
    (issue) => `- ${issue.file}${issue.line === undefined ? "" : `:${issue.line}`} [${issue.severity} ${issue.rule}] ${issue.message}`
  );
  return [
    `SonarQube's quality gate failed on the pull request that upgrades ${input.pkg} to ${input.to}.`,
    input.failedConditions.length > 0 ? `Failed conditions: ${input.failedConditions.join("; ")}.` : "",
    "Fix these SonarQube issues in the code, keeping behaviour the same and the tests passing. Do not commit.",
    ...(lines.length > 0 ? lines : ["(SonarQube listed no individual issues; look at the failed conditions.)"])
  ]
    .filter((line) => line !== "")
    .join("\n");
}
