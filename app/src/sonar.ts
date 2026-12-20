import type { SonarConfig } from "./config.js";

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

/** Reads SonarQube Cloud's verdict on a pull request through its Web API. */
export class SonarClient {
  constructor(
    private readonly config: SonarConfig,
    private readonly fetchImpl: Fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
  ) {}

  get configured(): boolean {
    return this.config.token !== undefined && this.config.projectKey !== undefined;
  }

  async gate(pullRequest: number): Promise<GateResult> {
    if (!this.configured) {
      return { status: "UNAVAILABLE", detail: "SONAR_TOKEN or SONAR_PROJECT_KEY is not set", failedConditions: [] };
    }
    const body = await this.get("/api/qualitygates/project_status", { pullRequest: String(pullRequest) });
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

  /** Polls until the gate has a verdict for the pull request, or the configured timeout passes. */
  async waitForGate(pullRequest: number, onPoll?: (result: GateResult) => void): Promise<GateResult> {
    const deadline = Date.now() + this.config.gateTimeoutMs;
    for (;;) {
      const result = await this.gate(pullRequest);
      onPoll?.(result);
      if (result.status !== "PENDING") return result;
      if (Date.now() + this.config.pollIntervalMs > deadline) {
        return { ...result, detail: `no verdict after ${Math.round(this.config.gateTimeoutMs / 60_000)} min: ${result.detail}` };
      }
      await this.sleep(this.config.pollIntervalMs);
    }
  }

  async openIssues(pullRequest: number): Promise<SonarIssue[]> {
    if (!this.configured) return [];
    const body = await this.get("/api/issues/search", {
      componentKeys: this.config.projectKey ?? "",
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

  private async get(path: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(path, this.config.host);
    url.searchParams.set("projectKey", this.config.projectKey ?? "");
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${this.config.token ?? ""}` } });
    // SonarQube answers 404 until the pull request has been analysed once.
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw new Error(`SonarQube ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    return response.json();
  }
}
