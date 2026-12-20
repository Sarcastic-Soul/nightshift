export type Bump = "patch" | "minor" | "major" | "none" | "unknown";

export interface OutdatedPackage {
  readonly name: string;
  readonly current: string;
  readonly latest: string;
  readonly dev: boolean;
}

export type UpgradeCandidate = {
  readonly name: string;
  readonly from: string;
  readonly to: string;
  readonly bump: Bump;
  readonly dev: boolean;
};

export type SkippedPackage = { readonly name: string; readonly reason: string };

export type UpgradePlan = {
  readonly selected: UpgradeCandidate[];
  readonly skipped: SkippedPackage[];
};

export interface PackageManifest {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export function parseVersion(text: string): Version | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(text.trim());
  if (!match) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function classifyBump(from: string, to: string): Bump {
  const a = parseVersion(from);
  const b = parseVersion(to);
  if (!a || !b) return "unknown";
  if (b.major !== a.major) return b.major > a.major ? "major" : "none";
  if (b.minor !== a.minor) return b.minor > a.minor ? "minor" : "none";
  if (b.patch !== a.patch) return b.patch > a.patch ? "patch" : "none";
  return "none";
}

/**
 * Reads `npm outdated --json`. npm exits 1 when something is outdated, so callers pass stdout
 * whatever the exit code. Packages that are not installed yet (`current` missing) are skipped: the
 * crew upgrades what the app really runs, it does not install new things.
 */
export function parseOutdated(json: string, manifest: PackageManifest): OutdatedPackage[] {
  const trimmed = json.trim();
  if (trimmed === "") return [];
  const parsed: unknown = JSON.parse(trimmed);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("npm outdated --json did not return an object");
  }
  const result: OutdatedPackage[] = [];
  for (const [name, raw] of Object.entries(parsed as Record<string, unknown>)) {
    // Workspaces make npm list one entry per location; the first one is enough.
    const info = (Array.isArray(raw) ? raw[0] : raw) as { current?: unknown; latest?: unknown } | undefined;
    if (typeof info?.current !== "string" || typeof info.latest !== "string") continue;
    const dev = manifest.devDependencies?.[name] !== undefined && manifest.dependencies?.[name] === undefined;
    result.push({ name, current: info.current, latest: info.latest, dev });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

const BUMP_ORDER: Record<Bump, number> = { patch: 0, minor: 1, major: 2, unknown: 3, none: 4 };

/**
 * Picks tonight's upgrades: safest first (patch, then minor, then major), runtime dependencies
 * before dev tools, at most `max` per cycle, and never one that is already done or failed before.
 */
export function planUpgrades(
  outdated: readonly OutdatedPackage[],
  options: { readonly allowMajor: boolean; readonly max: number; readonly alreadyHandled: ReadonlySet<string> }
): UpgradePlan {
  const skipped: SkippedPackage[] = [];
  const candidates: UpgradeCandidate[] = [];
  for (const pkg of outdated) {
    const bump = classifyBump(pkg.current, pkg.latest);
    const candidate: UpgradeCandidate = { name: pkg.name, from: pkg.current, to: pkg.latest, bump, dev: pkg.dev };
    if (options.alreadyHandled.has(upgradeKey(candidate))) {
      skipped.push({ name: pkg.name, reason: `already handled ${pkg.latest} on an earlier cycle` });
    } else if (bump === "none") {
      skipped.push({ name: pkg.name, reason: `installed ${pkg.current} is not older than ${pkg.latest}` });
    } else if (bump === "unknown") {
      skipped.push({ name: pkg.name, reason: `cannot compare versions ${pkg.current} and ${pkg.latest}` });
    } else if (bump === "major" && !options.allowMajor) {
      skipped.push({ name: pkg.name, reason: `major upgrade ${pkg.current} → ${pkg.latest} needs NIGHTSHIFT_ALLOW_MAJOR=1` });
    } else {
      candidates.push(candidate);
    }
  }
  candidates.sort(
    (a, b) => BUMP_ORDER[a.bump] - BUMP_ORDER[b.bump] || Number(a.dev) - Number(b.dev) || a.name.localeCompare(b.name)
  );
  const selected = candidates.slice(0, options.max);
  for (const later of candidates.slice(options.max)) {
    skipped.push({ name: later.name, reason: "over this cycle's limit; next cycle" });
  }
  return { selected, skipped };
}

/** Stable id of one upgrade, used for the durable epoch and the branch name. */
export function upgradeKey(candidate: Pick<UpgradeCandidate, "name" | "to">): string {
  return `${candidate.name}@${candidate.to}`;
}

export function branchName(candidate: Pick<UpgradeCandidate, "name" | "to">): string {
  const safe = `${candidate.name}-${candidate.to}`.replace(/^@/, "").replace(/[^A-Za-z0-9._-]+/g, "-");
  return `nightshift/deps/${safe}`;
}
