import { resolve } from "node:path";

export interface SonarConfig {
  readonly host: string;
  readonly token?: string;
  readonly projectKey?: string;
  /** How long the verifier waits for SonarQube to analyse a pull request. */
  readonly gateTimeoutMs: number;
  readonly pollIntervalMs: number;
}

export interface NightConfig {
  /** Git URL of the repository the crew works on. */
  readonly repoUrl: string;
  /** `owner/name` on GitHub, for pull requests. */
  readonly githubRepo: string;
  readonly baseBranch: string;
  /** Where the crew keeps its own clone of the target repository. Never the checkout Night Shift runs from. */
  readonly workDir: string;
  /** The npm package inside the clone whose dependencies are watched. */
  readonly appSubdir: string;
  readonly runsDir: string;
  /** Omega model spec: `echo` (no key, deterministic text), `tirion` (headless Tirion, e.g. on a Claude subscription, no key) or `vendor:model`, e.g. `nebius:<model id>`. */
  readonly modelSpec: string;
  /** Length of the shift. The hackathon needs 6+ hours. */
  readonly shiftHours: number;
  /** Minutes between two scans for outdated packages. */
  readonly cycleMinutes: number;
  readonly maxUpgradesPerCycle: number;
  readonly allowMajor: boolean;
  /** Push branches and open pull requests. Off: everything runs locally and nothing leaves the machine. */
  readonly publish: boolean;
  /** Merge a pull request once tests and the SonarQube gate pass. Off: it waits for a human. */
  readonly autoMerge: boolean;
  readonly tirionCommand: string;
  readonly tirionArgs: readonly string[];
  readonly tirionTimeoutMs: number;
  readonly maxTirionAttempts: number;
  readonly testTimeoutMs: number;
  readonly sonar: SonarConfig;
}

type Env = Readonly<Record<string, string | undefined>>;

export function loadConfig(env: Env = process.env, appDir: string = process.cwd()): NightConfig {
  const repoRoot = resolve(appDir, "..");
  const githubRepo = text(env.NIGHTSHIFT_GITHUB_REPO, "Sarcastic-Soul/nightshift");
  return {
    repoUrl: text(env.NIGHTSHIFT_REPO_URL, `https://github.com/${githubRepo}.git`),
    githubRepo,
    baseBranch: text(env.NIGHTSHIFT_BASE_BRANCH, "main"),
    workDir: resolve(repoRoot, text(env.NIGHTSHIFT_WORK_DIR, ".work/target")),
    appSubdir: text(env.NIGHTSHIFT_APP_SUBDIR, "sample-app"),
    runsDir: resolve(repoRoot, text(env.NIGHTSHIFT_RUNS_DIR, "runs")),
    modelSpec: text(env.NIGHTSHIFT_MODEL, "echo"),
    shiftHours: positive(env.NIGHTSHIFT_SHIFT_HOURS, 6.5),
    cycleMinutes: positive(env.NIGHTSHIFT_CYCLE_MINUTES, 30),
    maxUpgradesPerCycle: positive(env.NIGHTSHIFT_MAX_UPGRADES_PER_CYCLE, 5),
    allowMajor: flag(env.NIGHTSHIFT_ALLOW_MAJOR, true),
    publish: flag(env.NIGHTSHIFT_PUBLISH, false),
    autoMerge: flag(env.NIGHTSHIFT_AUTO_MERGE, false),
    tirionCommand: text(env.TIRION_COMMAND, "tirion"),
    tirionArgs: words(env.TIRION_EXTRA_ARGS),
    tirionTimeoutMs: positive(env.TIRION_TIMEOUT_MINUTES, 20) * 60_000,
    maxTirionAttempts: positive(env.TIRION_MAX_ATTEMPTS, 2),
    testTimeoutMs: positive(env.NIGHTSHIFT_TEST_TIMEOUT_MINUTES, 10) * 60_000,
    sonar: {
      host: text(env.SONAR_HOST_URL, "https://sonarcloud.io"),
      token: optional(env.SONAR_TOKEN),
      projectKey: optional(env.SONAR_PROJECT_KEY),
      gateTimeoutMs: positive(env.SONAR_GATE_TIMEOUT_MINUTES, 20) * 60_000,
      pollIntervalMs: positive(env.SONAR_POLL_SECONDS, 30) * 1000
    }
  };
}

function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function text(value: string | undefined, fallback: string): string {
  return optional(value) ?? fallback;
}

function words(value: string | undefined): string[] {
  return optional(value)?.split(/\s+/) ?? [];
}

function positive(value: string | undefined, fallback: number): number {
  const raw = optional(value);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Expected a positive number, got "${raw}"`);
  }
  return parsed;
}

function flag(value: string | undefined, fallback: boolean): boolean {
  const raw = optional(value)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  throw new Error(`Expected a true/false flag, got "${value}"`);
}
