import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OmegaRuntime, ProviderRegistry } from "@future-agi/omega-core";
import type { Exec } from "../src/exec.js";
import { TirionModelProvider } from "../src/tirion-model.js";

const agent = {
  id: "night-shift-reporter",
  name: "Night Shift Reporter",
  instructions: "You are the Reporter. Be honest.",
  model: "tirion"
};

test("an Omega agent on the tirion model gets its answer from headless Tirion, read-only", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "nightshift-voice-test-"));
  const calls: { command: string; args: readonly string[] }[] = [];
  const exec: Exec = async (command, args) => {
    calls.push({ command, args });
    return { code: 0, stdout: "tirion: session sess_123\nThree packages checked, one fixed.\n", stderr: "", timedOut: false };
  };
  const providers = new ProviderRegistry();
  providers.register(new TirionModelProvider(exec, { command: "tirion", timeoutMs: 1000, cwd }));
  const runtime = new OmegaRuntime({ providers });

  const output = await runtime.run(agent, { input: "Summarise tonight.", sessionId: "s1", userId: "u", workspaceId: "w" });

  assert.equal(output.content, "Three packages checked, one fixed.");
  assert.equal(calls.length, 1);
  const args = calls[0]!.args;
  assert.equal(args[args.indexOf("--mode") + 1], "ask");
  assert.equal(args[args.indexOf("--deny-tool") + 1], "*");
  assert.equal(args[args.indexOf("--reasoning-effort") + 1], "low");
  assert.equal(args[args.indexOf("-C") + 1], cwd);
  const prompt = args[args.indexOf("--prompt") + 1]!;
  assert.match(prompt, /You are the Reporter/);
  assert.match(prompt, /Summarise tonight\./);
});

test("a failed Tirion call is an error, so the crew falls back to its built-in text", async () => {
  const exec: Exec = async () => ({ code: 1, stdout: "", stderr: "usage limit reached", timedOut: false });
  const provider = new TirionModelProvider(exec, { command: "tirion", timeoutMs: 1000, cwd: tmpdir() });
  await assert.rejects(
    provider.generate({ agent, messages: [{ role: "user", content: "hi" }], tools: [], modalities: ["text"] }),
    /tirion exited 1: usage limit reached/
  );
});
