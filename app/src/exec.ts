import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export interface ExecResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface ExecOptions {
  readonly cwd: string;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
}

/** Runs a program without a shell. Injected everywhere so tests can fake the outside world. */
export type Exec = (command: string, args: readonly string[], options: ExecOptions) => Promise<ExecResult>;

const MAX_CAPTURE = 200_000;
/** After SIGTERM on a timeout, how long the process group gets before SIGKILL. */
const KILL_GRACE_MS = 10_000;
/** After the program exits, how long its pipes may stay open (a grandchild holding them must not hang the crew). */
const EXIT_GRACE_MS = 1_000;

/** Process groups of the programs running now, so a stopping crew can take them down with it. */
const runningGroups = new Set<number>();
/** File that lists `runningGroups`, one per line, so a restarted crew or the supervisor can kill what a dead crew left. */
let childrenFile: string | undefined;

/** Makes `exec` keep `path` up to date with the process groups it runs (undefined: keep no file). */
export function recordChildrenIn(path: string | undefined): void {
  childrenFile = path;
}

function writeChildren(): void {
  if (childrenFile === undefined) return;
  try {
    writeFileSync(childrenFile, [...runningGroups].map((pgid) => `${pgid}\n`).join(""));
  } catch {
    // Bookkeeping only: a full disk must not stop the program from running.
  }
}

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * SIGKILLs every process group listed in `path` that is still alive (programs a dead crew left running),
 * clears the file and returns the groups it killed.
 */
export function killRecordedGroups(path: string): number[] {
  if (!existsSync(path)) return [];
  const alive = readFileSync(path, "utf8")
    .split("\n")
    .map(Number)
    .filter((pgid) => Number.isInteger(pgid) && pgid > 0 && pgid !== process.pid && groupAlive(pgid));
  for (const pgid of alive) killGroup(pgid, "SIGKILL");
  writeFileSync(path, "");
  return alive;
}

function killGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The whole group is already gone.
  }
}

/** Sends SIGTERM to every program the crew started that is still running. */
export function killRunningChildren(): void {
  for (const pid of runningGroups) killGroup(pid, "SIGTERM");
}

export const exec: Exec = (command, args, options) =>
  new Promise((resolve) => {
    // Its own process group, so a timeout takes down every process it started, not just the first one.
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true
    });
    const pid = child.pid;
    if (pid !== undefined) {
      runningGroups.add(pid);
      writeChildren();
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let exitGrace: NodeJS.Timeout | undefined;
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killGroup(pid, "SIGTERM");
          setTimeout(() => killGroup(pid, "SIGKILL"), KILL_GRACE_MS).unref();
        }, options.timeoutMs)
      : undefined;
    const finish = (code: number, extraError = ""): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(exitGrace);
      if (pid !== undefined && runningGroups.delete(pid)) writeChildren();
      resolve({ code, stdout, stderr: `${stderr}${extraError}`, timedOut });
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-MAX_CAPTURE);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-MAX_CAPTURE);
    });
    child.on("error", (error) => finish(127, error.message));
    child.on("exit", (code) => {
      exitGrace = setTimeout(() => {
        // Something the program started still holds its output open: stop it and stop listening.
        killGroup(pid, "SIGTERM");
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code ?? 1);
      }, EXIT_GRACE_MS);
    });
    child.on("close", (code) => finish(code ?? 1));
  });

/** Like `exec`, but throws when the command fails. For steps where failure means "infrastructure broke". */
export async function mustExec(run: Exec, command: string, args: readonly string[], options: ExecOptions): Promise<ExecResult> {
  const result = await run(command, args, options);
  if (result.code !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (exit ${result.code}${result.timedOut ? ", timed out" : ""}): ${tail(result.stderr || result.stdout, 800)}`);
  }
  return result;
}

export type Sleep = (ms: number) => Promise<void>;

export const realSleep: Sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Waits between tries of a network call: 3 tries in all. */
export const RETRY_DELAYS_MS: readonly number[] = [10_000, 30_000];

/**
 * Runs `action` up to `delaysMs.length + 1` times, sleeping the given delays between tries, and throws
 * the last error when every try failed. For network calls that fail now and then (git, npm, gh, HTTP).
 */
export async function withRetries<T>(
  action: () => Promise<T>,
  options: {
    readonly sleep: Sleep;
    readonly delaysMs?: readonly number[];
    /** Whether this error is worth another try; by default every error is. */
    readonly retryIf?: (error: unknown) => boolean;
    readonly onRetry?: (error: unknown, waitMs: number) => void;
  }
): Promise<T> {
  const delays = options.delaysMs ?? RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      const wait = delays[attempt];
      if (wait === undefined || options.retryIf?.(error) === false) throw error;
      options.onRetry?.(error, wait);
      await options.sleep(wait);
    }
  }
}

export function tail(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `…${trimmed.slice(-max)}`;
}
