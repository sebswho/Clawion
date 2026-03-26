import { describe, expect, test } from "bun:test";
import { runCli } from "../src/cli.ts";
import type { IncidentAnalyzer } from "../src/llm/analyzer.ts";
import type { LlmCallRecord } from "../src/domain/types.ts";
import { createFakeShell } from "./helpers/fake-shell.ts";
import { createMemoryHistoryStore } from "./helpers/memory-history-store.ts";

describe("incident analysis", () => {
  test("attaches llm analysis to incidents and stores llm call history", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "docker ps --format {{json .}}": {
        exitCode: 0,
        stdout: '{"ID":"abc123","Names":"api","State":"running","Status":"Up 2 minutes (unhealthy)"}\n'
      },
      "docker inspect abc123 --format {{json .State.Health.Status}} {{json .RestartCount}}": {
        exitCode: 0,
        stdout: '"unhealthy" 1'
      },
      "systemctl list-units --type=service --state=failed --no-legend --no-pager": {
        exitCode: 0,
        stdout: ""
      },
      "nginx -t": { exitCode: 0, stderr: "syntax is ok" },
      "df -Pk /": { exitCode: 0, stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 100 40 60 40% /\n" },
      "free": { exitCode: 0, stdout: "Mem: 100 40 60" },
      "docker restart api": { exitCode: 0, stdout: "api" },
      "docker inspect api --format {{json .State.Health.Status}}": { exitCode: 0, stdout: '"healthy"' }
    });
    const llm: IncidentAnalyzer = {
      async analyzeIncident() {
        return {
          analysis: {
            summary: "Container health check is failing but restart is low blast radius.",
            diagnosis: "The service is reachable enough to inspect, and a targeted restart is the safest first action.",
            operatorBrief: "Restart only the api container, then verify health recovers.",
            confidence: "high",
            suggestedActions: ["Restart the unhealthy api container", "Inspect recent container logs if verification fails"],
            nextSteps: ["Watch for the next health check cycle"],
            whySafe: "Only one unhealthy container will be restarted.",
            degraded: false,
            source: "llm",
            provider: "openai-compatible",
            model: "gpt-4.1-mini",
            generatedAt: "2026-03-26T00:00:00.000Z"
          },
          callRecord: {
            id: "llm-call-1",
            timestamp: "2026-03-26T00:00:00.000Z",
            provider: "openai-compatible",
            model: "gpt-4.1-mini",
            purpose: "incident-analysis",
            inputSummary: "docker.container.unhealthy container:api",
            outputSummary: "restart low blast radius",
            inputTokens: 128,
            outputTokens: 64,
            costUsd: 0.0021,
            ok: true
          } satisfies LlmCallRecord
        };
      },
      async testConnection() {
        return {
          ok: true,
          provider: "openai-compatible",
          model: "gpt-4.1-mini",
          summary: "connected"
        };
      }
    };

    const result = await runCli(["status", "--json"], {
      shell,
      history,
      llm
    });

    expect(result.exitCode).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.incidents).toHaveLength(1);
    expect(payload.incidents[0].analysis.summary).toContain("low blast radius");
    expect(history.llmCalls).toHaveLength(1);
    expect(history.llmCalls[0].purpose).toBe("incident-analysis");
  });

  test("falls back to deterministic analysis when llm is unavailable", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({});
    const llm: IncidentAnalyzer = {
      async analyzeIncident() {
        throw new Error("upstream unavailable");
      },
      async testConnection() {
        return {
          ok: false,
          provider: "openai-compatible",
          model: "gpt-4.1-mini",
          summary: "upstream unavailable"
        };
      }
    };

    const connectResult = await runCli(
      [
        "channels",
        "feishu",
        "connect",
        "--app-id",
        "cli_demo",
        "--app-secret",
        "secret_demo",
        "--target",
        "chat_id:oc_demo_ops",
        "--json"
      ],
      {
        shell,
        history,
        llm
      }
    );
    expect(connectResult.exitCode).toBe(0);

    const injectResult = await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history,
      llm
    });
    const incident = JSON.parse(injectResult.stdout).incident;
    expect(incident.analysis.degraded).toBe(true);
    expect(incident.analysis.source).toBe("fallback");
    expect(incident.analysis.summary).toContain("Clawion");
  });
});
