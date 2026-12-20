import type { SonarConfig } from "./config.js";
import { realSleep, withRetries, type Sleep } from "./exec.js";

export type GateStatus = "OK" | "ERROR" | "PENDING" | "UNAVAILABLE";

export type GateResult = {
  readonly status: GateStatus;
  readonly detail: string;
  readonly failedConditions: string[];
};

export type SonarIssue = {
  readonly rule: string;
  readonly severity: string;
  readonly message: string;
  readonly file: string;
  readonly line?: number;
};

type Fetch = typeof fetch;

/** An answer worth asking again for: SonarQube is busy, rate-limiting or briefly down. */
class TransientSonarError extends Error {}

/** Reads SonarQube Cloud's verdict on a pull request through its Web API. */
export class SonarClient {
  constructor(
    private readonly config: SonarConfig,
    private readonly fetchImpl: Fetch = fetch,
    private readonly sleep: Sleep = realSleep,
    private readonly now: () => number = Date.now
  ) {}

  get configured(): boolean {
    return this.config.token !== undefined && this.config.projectKey !== undefined;
  }

  async gate(pullRequest: number): Promise<GateResult> {
    if (!this.configured) {
      return { status: "UNAVAILABLE", detail: "SONAR_TOKEN or SONAR_PROJECT_KEY is not set", failedConditions: [] };
    }
    const body = await this.get("/api/qualitygates/project_status", { projectKey: this.projectKey, pullRequest: String(pullRequest) });
    if (body === undefined) {
      return { status: "PENDING", detail: "no analysis for this pull request yet", failedConditions: [] };
    }
    const status = (body as { projectStatus?: { status?: string; conditions?: unknown[] } }).projectStatus;
    const failedConditions = (status?.conditions ?? [])
      .map((c) => c as { status?: string; metricKey?: string; actualValue?: string; errorThreshold?: string })
      .filter((c) => c.status === "ERROR")
      .map((c) => `${c.metricKey ?? "?"} is ${c.actualValue ?? "?"} (limit ${c.errorThreshold ?? "?"})`);
    if (status?.status === "OK") return { status: "OK", detail: "quality gate passed", failedConditions };
    if (status?.status === "ERROR") return { status: "ERROR", detail: "quality gate failed", failedConditions };
    return { status: "PENDING", detail: `gate status ${status?.status ?? "missing"}`, failedConditions };
  }

  /** Polls until the gate has a verdict for the pull request, or `timeoutMs` (default: the configured gate timeout) passes. */
  async waitForGate(pullRequest: number, onPoll?: (result: GateResult) => void, timeoutMs = this.config.gateTimeoutMs): Promise<GateResult> {
    const result = await this.pollUntil(timeoutMs, async () => {
      const gate = await this.gate(pullRequest);
      onPoll?.(gate);
      return { done: gate.status !== "PENDING", value: gate };
    });
    return result.done ? result.value : { ...result.value, detail: `no verdict after ${Math.round(timeoutMs / 60_000)} min: ${result.value.detail}` };
  }

  /**
   * Waits until SonarQube has analysed commit `sha` of the pull request (or analysed it at all after
   * `sinceMs`), so a gate read afterwards is about that commit and not an older one. True once it has.
   */
  async waitForAnalysis(pullRequest: number, sha: string, sinceMs: number, timeoutMs = this.config.gateTimeoutMs): Promise<boolean> {
    if (!this.configured) return true;
    const result = await this.pollUntil(timeoutMs, async () => {
      const body = await this.get("/api/project_pull_requests/list", { project: this.projectKey });
      const entry = ((body as { pullRequests?: unknown[] } | undefined)?.pullRequests ?? [])
        .map((raw) => raw as { key?: string; analysisDate?: string; commit?: { sha?: string } })
        .find((pr) => pr.key === String(pullRequest));
      const analysedAt = entry?.analysisDate ? Date.parse(entry.analysisDate) : Number.NaN;
      const done = entry?.commit?.sha === sha || analysedAt > sinceMs;
      return { done, value: done };
    });
    return result.done;
  }

  async openIssues(pullRequest: number): Promise<SonarIssue[]> {
    if (!this.configured) return [];
    const body = await this.get("/api/issues/search", {
      projectKey: this.projectKey,
      componentKeys: this.projectKey,
      pullRequest: String(pullRequest),
      resolved: "false",
      ps: "50"
    });
    const issues = (body as { issues?: unknown[] } | undefined)?.issues ?? [];
    return issues.map((raw) => {
      const issue = raw as { rule?: string; severity?: string; message?: string; component?: string; line?: number };
      const component = issue.component ?? "";
      return {
        rule: issue.rule ?? "?",
        severity: issue.severity ?? "?",
        message: issue.message ?? "",
        file: component.includes(":") ? component.slice(component.indexOf(":") + 1) : component,
        ...(issue.line === undefined ? {} : { line: issue.line })
      };
    });
  }

  private get projectKey(): string {
    return this.config.projectKey ?? "";
  }

  private async pollUntil<T>(timeoutMs: number, probe: () => Promise<{ done: boolean; value: T }>): Promise<{ done: boolean; value: T }> {
    const deadline = this.now() + timeoutMs;
    for (;;) {
      const result = await probe();
      if (result.done || this.now() + this.config.pollIntervalMs > deadline) return result;
      await this.sleep(this.config.pollIntervalMs);
    }
  }

  /** One Web API call, tried up to 3 times when the network or SonarQube itself fails. */
  private get(path: string, params: Record<string, string>): Promise<unknown> {
    return withRetries(() => this.getOnce(path, params), {
      sleep: this.sleep,
      // fetch rejects with a TypeError when the network fails.
      retryIf: (error) => error instanceof TransientSonarError || error instanceof TypeError
    });
  }

  private async getOnce(path: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(path, this.config.host);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${this.config.token ?? ""}` } });
    // SonarQube answers 404 until the pull request has been analysed once.
    if (response.status === 404) return undefined;
    if (!response.ok) {
      const message = `SonarQube ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`;
      throw response.status === 429 || response.status >= 500 ? new TransientSonarError(message) : new Error(message);
    }
    return response.json();
  }
}
