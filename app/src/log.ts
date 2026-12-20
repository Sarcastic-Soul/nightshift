import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Role = "shift" | "scout" | "upgrader" | "tirion" | "verifier" | "reporter";

export interface NightEvent {
  readonly at: string;
  readonly role: Role;
  readonly kind: string;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

/**
 * The timestamped run log the hackathon asks for. Two files per run:
 * `night.log` for people, `events.jsonl` for the morning report.
 */
export class NightLog {
  readonly logPath: string;
  readonly eventsPath: string;

  constructor(
    readonly runDir: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly echo: boolean = true
  ) {
    mkdirSync(runDir, { recursive: true });
    this.logPath = join(runDir, "night.log");
    this.eventsPath = join(runDir, "events.jsonl");
  }

  event(role: Role, kind: string, message: string, data?: Record<string, unknown>): NightEvent {
    const entry: NightEvent = { at: this.clock().toISOString(), role, kind, message, ...(data ? { data } : {}) };
    const line = `${entry.at} [${role.padEnd(8)}] ${message}`;
    appendFileSync(this.logPath, `${line}\n`);
    appendFileSync(this.eventsPath, `${JSON.stringify(entry)}\n`);
    if (this.echo) console.log(line);
    return entry;
  }

  info(role: Role, message: string, data?: Record<string, unknown>): NightEvent {
    return this.event(role, "info", message, data);
  }

  events(): NightEvent[] {
    return readEvents(this.eventsPath);
  }
}

export function readEvents(path: string): NightEvent[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as NightEvent];
      } catch {
        // A crash can tear the last line; skip it rather than lose the whole log.
        return [];
      }
    });
}
