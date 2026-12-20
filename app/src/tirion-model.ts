import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { messageToText, type ModelProvider, type ModelRequest, type ModelResponse } from "@future-agi/omega-core";
import { tail, type Exec } from "./exec.js";

export const TIRION_MODEL_ID = "tirion";

/** Linux caps one argument at 128 KiB; stay well under it. */
const MAX_PROMPT_CHARS = 100_000;

export interface TirionModelOptions {
  readonly command: string;
  readonly timeoutMs: number;
  /** Empty folder Tirion runs in, so a text-only answer can't touch the target repo. Defaults to a fresh temp folder. */
  readonly cwd?: string;
}

/**
 * An Omega model provider that answers with headless Tirion (`tirion --prompt`). Tirion uses whatever
 * model it is set up with, such as a Claude subscription, so the crew needs no API key of its own.
 * The crew's agents only write text, so Tirion runs in ask mode with every tool denied.
 */
export class TirionModelProvider implements ModelProvider {
  readonly id = TIRION_MODEL_ID;
  readonly supports = ["text"] as const;
  readonly billingSource = "caller" as const;
  private readonly cwd: string;

  constructor(
    private readonly run: Exec,
    private readonly options: TirionModelOptions
  ) {
    this.cwd = options.cwd ?? mkdtempSync(join(tmpdir(), "nightshift-tirion-voice-"));
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const prompt = promptFor(request);
    const result = await this.run(
      this.options.command,
      [
        "-C",
        this.cwd,
        "--mode",
        "ask",
        "--quiet",
        "--deny-tool",
        "*",
        "--no-subagents",
        "--no-memory-auto-save",
        // The agents only write short prose; deep reasoning would just cost time and quota.
        "--reasoning-effort",
        "low",
        "--prompt",
        prompt
      ],
      { cwd: this.cwd, timeoutMs: this.options.timeoutMs }
    );
    if (result.code !== 0) {
      throw new Error(
        `tirion exited ${result.code}${result.timedOut ? " (timed out)" : ""}: ${tail(result.stderr || result.stdout, 400)}`
      );
    }
    const content = stripSessionLine(result.stdout).trim();
    if (content === "") throw new Error(`tirion gave an empty answer: ${tail(result.stderr, 400)}`);
    return { content };
  }
}

/** Flattens Omega's chat request into one prompt: the agent's instructions, then the conversation. */
export function promptFor(request: ModelRequest): string {
  const parts: string[] = [];
  const hasSystem = request.messages.some((message) => message.role === "system");
  if (!hasSystem && request.agent.instructions) parts.push(request.agent.instructions);
  for (const message of request.messages) {
    const text = messageToText(message).trim();
    if (text === "") continue;
    parts.push(message.role === "user" || message.role === "system" ? text : `[${message.role}] ${text}`);
  }
  parts.push("Answer with the text only. Do not use tools.");
  const prompt = parts.join("\n\n");
  return prompt.length <= MAX_PROMPT_CHARS ? prompt : `…${prompt.slice(-MAX_PROMPT_CHARS)}`;
}

/** Tirion prints `tirion: session <id>` before the answer; that line is not part of it. */
function stripSessionLine(stdout: string): string {
  return stdout.replace(/^tirion: session \S+\s*\n/m, "");
}
