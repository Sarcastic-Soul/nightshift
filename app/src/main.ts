import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { loadConfig, type NightConfig } from "./config.js";
import { OmegaCrew, errorText } from "./crew.js";
import { exec } from "./exec.js";
import { NightLog, readEvents } from "./log.js";
import { NightPipeline, TASK_ID } from "./pipeline.js";
import { collectFacts, fallbackOpening, renderReport, reporterBrief } from "./report.js";
import { SonarClient } from "./sonar.js";
import { TirionWorker } from "./tirion.js";

/** The crew's Omega agents. With NIGHTSHIFT_MODEL=tirion their text comes from headless Tirion. */
function crewFor(config: NightConfig, log: NightLog, runId: string): OmegaCrew {
  return new OmegaCrew(config.modelSpec, log, runId, {
    command: config.tirionCommand,
    timeoutMs: Math.min(config.tirionTimeoutMs, 5 * 60_000)
  });
}

type RunState = { readonly runId: string; readonly startedAt: string; readonly deadline: string };

const HEARTBEAT_MS = 15 * 60_000;

async function main(): Promise<void> {
  const config = loadConfig();
  mkdirSync(config.runsDir, { recursive: true });
  const runId = pickRunId(config);
  const runDir = join(config.runsDir, runId);
  const log = new NightLog(runDir);
  const releaseLock = takeLock(runDir);
  const state = startOrResume(config, runId, log);

  const crew = crewFor(config, log, runId);
  const journal = new FileOmegaDurableTaskJournalStore(join(runDir, "journal.jsonl"));
  const pipeline = new NightPipeline({
    config,
    exec,
    log,
    crew,
    tirion: new TirionWorker(config, exec),
    sonar: new SonarClient(config.sonar),
    journal
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      log.event("shift", "stopped", `stopped by ${signal}; run \`npm run night\` again to resume ${runId}`);
      releaseLock();
      process.exit(130);
    });
  }

  const deadline = Date.parse(state.deadline);
  let cycle = await firstCycle(journal);
  while (Date.now() < deadline) {
    const cycleStart = Date.now();
    try {
      const plan = await pipeline.scanCycle(cycle);
      for (const candidate of plan.selected) {
        if (Date.now() >= deadline) break;
        try {
          await pipeline.upgrade(candidate);
        } catch (error) {
          log.event("upgrader", "error", `${candidate.name}@${candidate.to} stopped on an error; it will be retried next cycle: ${errorText(error)}`);
        }
      }
    } catch (error) {
      log.event("scout", "error", `cycle ${cycle} scan failed; trying again next cycle: ${errorText(error)}`);
    }
    await writeReport(config, runId, crew, false);
    cycle++;
    await restUntil(Math.min(cycleStart + config.cycleMinutes * 60_000, deadline), log, cycle);
  }

  log.event("shift", "shift_end", `shift over after ${((Date.now() - Date.parse(state.startedAt)) / 3_600_000).toFixed(2)} h`);
  const path = await writeReport(config, runId, crew, true);
  log.info("reporter", `morning report written to ${path}`);
  rmSync(join(config.runsDir, ".active-run"), { force: true });
  releaseLock();
}

/** Reuse the unfinished run, so a restart after a crash continues it instead of starting over. */
function pickRunId(config: NightConfig): string {
  const fromEnv = process.env.NIGHTSHIFT_RUN_ID?.trim();
  const activeFile = join(config.runsDir, ".active-run");
  const runId = fromEnv || (existsSync(activeFile) ? readFileSync(activeFile, "utf8").trim() : "") || `night-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
  writeFileSync(activeFile, `${runId}\n`);
  return runId;
}

function takeLock(runDir: string): () => void {
  const lockPath = join(runDir, "shift.lock");
  if (existsSync(lockPath)) {
    const pid = Number(readFileSync(lockPath, "utf8"));
    if (Number.isInteger(pid) && pid !== process.pid && isAlive(pid)) {
      throw new Error(`another shift (pid ${pid}) is already running this run; stop it first`);
    }
  }
  writeFileSync(lockPath, String(process.pid));
  return () => rmSync(lockPath, { force: true });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startOrResume(config: NightConfig, runId: string, log: NightLog): RunState {
  const statePath = join(log.runDir, "run.json");
  if (existsSync(statePath)) {
    const state = JSON.parse(readFileSync(statePath, "utf8")) as RunState;
    const last = log.events().at(-1);
    if (last && last.kind !== "stopped" && last.kind !== "shift_end") {
      log.event("shift", "crash_detected", `the last shift died without stopping (last sign of life ${last.at}); restarting from the journal`, { lastSignOfLife: last.at });
    }
    log.event("shift", "shift_resume", `resuming ${runId}; shift ends at ${state.deadline}`);
    return state;
  }
  const now = new Date();
  const state: RunState = { runId, startedAt: now.toISOString(), deadline: new Date(now.getTime() + config.shiftHours * 3_600_000).toISOString() };
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  log.event("shift", "shift_start", `night shift ${runId} clocks in for ${config.shiftHours} h (until ${state.deadline}); model ${config.modelSpec}; target ${config.repoUrl} ${config.appSubdir}/; publish ${config.publish}, auto-merge ${config.autoMerge}`);
  return state;
}

async function firstCycle(journal: FileOmegaDurableTaskJournalStore): Promise<number> {
  const records = await journal.list({ taskId: TASK_ID });
  const cycles = records.map((r) => /^cycle-(\d+)$/.exec(r.epochId)?.[1]).filter((n): n is string => n !== undefined).map(Number);
  return cycles.length > 0 ? Math.max(...cycles) : 1;
}

async function restUntil(until: number, log: NightLog, nextCycle: number): Promise<void> {
  while (Date.now() < until) {
    const wait = Math.min(HEARTBEAT_MS, until - Date.now());
    await new Promise((done) => setTimeout(done, wait));
    if (Date.now() < until) log.event("shift", "heartbeat", `on shift, waiting; cycle ${nextCycle} starts at ${new Date(until).toISOString()}`);
  }
}

async function writeReport(config: NightConfig, runId: string, crew: OmegaCrew, final: boolean): Promise<string> {
  const runDir = join(config.runsDir, runId);
  const facts = collectFacts(runId, readEvents(join(runDir, "events.jsonl")), new Date());
  const fallback = fallbackOpening(facts);
  const opening = final ? await crew.ask("reporter", reporterBrief(facts), fallback) : `${fallback} _(The shift is still running; this report updates after every cycle.)_`;
  const path = join(runDir, "morning-report.md");
  writeFileSync(path, renderReport(facts, opening));
  return path;
}

async function reportOnly(runId: string): Promise<void> {
  const config = loadConfig();
  const log = new NightLog(join(config.runsDir, runId), undefined, false);
  const path = await writeReport(config, runId, crewFor(config, log, runId), true);
  console.log(path);
}

// Settings such as SONAR_TOKEN live in app/.env (git-ignored). Variables already set in the shell win.
if (existsSync(".env")) process.loadEnvFile(".env");

const [command, argument] = process.argv.slice(2);
const job = command === "report" && argument ? reportOnly(argument) : main();
job.catch((error: unknown) => {
  console.error(`night shift stopped: ${errorText(error)}`);
  process.exitCode = 1;
});
