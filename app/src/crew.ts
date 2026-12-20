import {
  EchoModelProvider,
  OmegaRuntime,
  ProviderRegistry,
  createProviderFromModel,
  type AgentSpec
} from "@future-agi/omega-core";
import { exec } from "./exec.js";
import type { NightLog, Role } from "./log.js";
import { TIRION_MODEL_ID, TirionModelProvider, type TirionModelOptions } from "./tirion-model.js";

type CrewRole = Extract<Role, "scout" | "upgrader" | "verifier" | "reporter">;

const DEFAULT_TIRION_MODEL: TirionModelOptions = { command: "tirion", timeoutMs: 5 * 60_000 };

const INSTRUCTIONS: Record<CrewRole, string> = {
  scout:
    "You are the Scout of a night-shift crew that keeps npm dependencies up to date. Given the outdated packages and tonight's plan, write one short line per selected package on its upgrade risk (breaking changes to expect for a major bump, low risk for a patch). Plain text, no preamble.",
  upgrader:
    "You are the Upgrader of a night-shift dependency crew. Write a concise pull request description in Markdown for the upgrade you are given: what changed, why it is safe or what was fixed to make it pass, and what a reviewer should check. No preamble.",
  verifier:
    "You are the Verifier of a night-shift dependency crew. Given test and SonarQube results for an upgrade, answer with a one-paragraph verdict a reviewer can trust. Be strict: anything failing or unknown is not ready to merge.",
  reporter:
    "You are the Reporter of a night-shift dependency crew. Write the opening of a morning report for a developer who just woke up: three to five friendly, honest sentences about what happened overnight, including anything that went wrong. Use only the facts given. Passing tests and the SonarQube gate are separate checks: never call an upgrade untested when its tests passed."
};

/** Something that can ask a crew member for words. The pipeline only needs this, so tests can fake it. */
export interface CrewVoice {
  ask(role: CrewRole, prompt: string, fallback: string): Promise<string>;
}

/**
 * The crew's Omega agents. Decisions that must be trustworthy (what to upgrade, whether tests and the
 * SonarQube gate passed, whether to merge) are made in code; the agents write the judgement and prose
 * around them. With the `echo` model, or when a model call fails, the deterministic fallback is used
 * and the log says so.
 */
export class OmegaCrew implements CrewVoice {
  private readonly runtime: OmegaRuntime;
  private readonly agents: Record<CrewRole, AgentSpec>;

  constructor(
    private readonly modelSpec: string,
    private readonly log: NightLog,
    private readonly runId: string,
    tirionModel: TirionModelOptions = DEFAULT_TIRION_MODEL
  ) {
    const providers = new ProviderRegistry();
    providers.register(
      modelSpec === "echo"
        ? new EchoModelProvider()
        : modelSpec === TIRION_MODEL_ID
          ? new TirionModelProvider(exec, tirionModel)
          : createProviderFromModel(modelSpec)
    );
    this.runtime = new OmegaRuntime({ providers });
    const spec = (role: CrewRole): AgentSpec => ({
      id: `night-shift-${role}`,
      name: `Night Shift ${role[0]?.toUpperCase()}${role.slice(1)}`,
      instructions: INSTRUCTIONS[role],
      model: modelSpec
    });
    this.agents = { scout: spec("scout"), upgrader: spec("upgrader"), verifier: spec("verifier"), reporter: spec("reporter") };
  }

  get usesModel(): boolean {
    return this.modelSpec !== "echo";
  }

  async ask(role: CrewRole, prompt: string, fallback: string): Promise<string> {
    if (!this.usesModel) return fallback;
    try {
      const output = await this.runtime.run(this.agents[role], {
        input: prompt,
        sessionId: `${this.runId}-${role}`,
        userId: "night-shift",
        workspaceId: "night-shift"
      });
      const raw = output.content;
      const content = (
        typeof raw === "string" ? raw : raw.map((part) => ("text" in part && typeof part.text === "string" ? part.text : "")).join("\n")
      ).trim();
      if (content === "") throw new Error("empty answer");
      return content;
    } catch (error) {
      this.log.event(role, "model_error", `model call failed, using the built-in text instead: ${errorText(error)}`);
      return fallback;
    }
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
