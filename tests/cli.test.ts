import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runCli } from "../src/cli.ts";
import type { IncidentAnalyzer } from "../src/llm/analyzer.ts";
import { NoopFeishuChannel } from "../src/channels/feishu.ts";
import { createFakeShell } from "./helpers/fake-shell.ts";
import { createMemoryHistoryStore } from "./helpers/memory-history-store.ts";

describe("cli", () => {
  test("findings command prints a docker unhealthy finding", async () => {
    const shell = createFakeShell({
      "docker ps --format {{json .}}": {
        exitCode: 0,
        stdout: '{"ID":"abc123","Names":"api","State":"running","Status":"Up 2 minutes (unhealthy)"}\n'
      },
      "docker inspect abc123 --format {{json .State.Health.Status}} {{json .RestartCount}}": {
        exitCode: 0,
        stdout: '"unhealthy" 2'
      },
      "systemctl list-units --type=service --state=failed --no-legend --no-pager": {
        exitCode: 0,
        stdout: ""
      },
      "nginx -t": { exitCode: 0, stderr: "syntax is ok" },
      "df -Pk /": { exitCode: 0, stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 100 40 60 40% /\n" },
      "free": { exitCode: 0, stdout: "Mem: 100 40 60" }
    });

    const result = await runCli(["findings", "--json"], {
      shell,
      history: createMemoryHistoryStore()
    });

    expect(result.exitCode).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.findings).toHaveLength(1);
    expect(payload.findings[0].kind).toBe("docker.container.unhealthy");
  });

  test("status command auto-executes the docker restart vertical slice", async () => {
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
      "docker restart 'api'": { exitCode: 0, stdout: "api" },
      "docker inspect 'api' --format {{json .State.Health.Status}}": { exitCode: 0, stdout: '"healthy"' }
    });

    const result = await runCli(["status", "--json"], {
      shell,
      history: createMemoryHistoryStore()
    });

    expect(result.exitCode).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.executions).toHaveLength(1);
    expect(payload.executions[0].decision).toBe("executed");
  });

  test("status creates incident records that can be listed, shown, and replayed", async () => {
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
      "docker restart 'api'": { exitCode: 0, stdout: "api" },
      "docker inspect 'api' --format {{json .State.Health.Status}}": { exitCode: 0, stdout: '"healthy"' }
    });

    const statusResult = await runCli(["status", "--json"], {
      shell,
      history
    });
    expect(statusResult.exitCode).toBe(0);

    const listResult = await runCli(["incidents", "list", "--json"], {
      shell,
      history
    });

    expect(listResult.exitCode).toBe(0);
    const listPayload = JSON.parse(listResult.stdout);
    expect(listPayload.incidents).toHaveLength(1);
    expect(listPayload.incidents[0].status).toBe("resolved");
    expect(listPayload.incidents[0].proposal.playbookId).toBe("docker.restart_unhealthy_container");

    const incidentId = listPayload.incidents[0].id;

    const showResult = await runCli(["incidents", "show", incidentId, "--json"], {
      shell,
      history
    });

    expect(showResult.exitCode).toBe(0);
    const showPayload = JSON.parse(showResult.stdout);
    expect(showPayload.incident.id).toBe(incidentId);
    expect(showPayload.incident.postmortem.summary).toContain("api");

    const replayResult = await runCli(["incidents", "replay", incidentId], {
      shell,
      history
    });

    expect(replayResult.exitCode).toBe(0);
    expect(replayResult.stdout).toContain("Incident Replay");
    expect(replayResult.stdout).toContain("docker.restart_unhealthy_container");
  });

  test("approvals commands operate on incident approvals", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "docker ps --format {{json .}}": { exitCode: 0, stdout: "" },
      "systemctl list-units --type=service --state=failed --no-legend --no-pager": {
        exitCode: 0,
        stdout: "nginx.service loaded failed failed\n"
      },
      "nginx -t": { exitCode: 0, stderr: "syntax is ok" },
      "df -Pk /": { exitCode: 0, stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 100 40 60 40% /\n" },
      "free": { exitCode: 0, stdout: "Mem: 100 40 60" },
      "systemctl is-active 'nginx.service'": { exitCode: 0, stdout: "inactive" },
      "systemctl restart 'nginx.service'": { exitCode: 0, stdout: "" }
    });

    const statusResult = await runCli(["status", "--json"], {
      shell,
      history
    });

    expect(statusResult.exitCode).toBe(0);
    const statusPayload = JSON.parse(statusResult.stdout);
    expect(statusPayload.executions).toHaveLength(0);

    const listResult = await runCli(["incidents", "list", "--json"], {
      shell,
      history
    });
    const incidentId = JSON.parse(listResult.stdout).incidents[0].id;

    const approveResult = await runCli(["approvals", "approve", incidentId, "--json"], {
      shell,
      history
    });

    expect(approveResult.exitCode).toBe(0);
    const approved = JSON.parse(approveResult.stdout);
    expect(approved.incident.status).toBe("resolved");
    expect(approved.execution.decision).toBe("executed");
  });

  test("channels feishu connect persists config and demo commands seed incidents", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "docker compose -f demo/docker-compose.yml down -v": {
        exitCode: 0,
        stdout: "stopped"
      }
    });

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
        "feishu:oc_demo_ops",
        "--approval-operator",
        "ou_demo",
        "--severity-threshold",
        "high",
        "--dedupe-window-ms",
        "120000",
        "--json"
      ],
      {
        shell,
        history
      }
    );

    expect(connectResult.exitCode).toBe(0);
    const connectPayload = JSON.parse(connectResult.stdout);
    expect(connectPayload.config.defaultChatTarget).toBe("feishu:oc_demo_ops");
    expect(connectPayload.config.approvalOperators).toEqual(["ou_demo"]);

    const injectResult = await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history
    });
    expect(injectResult.exitCode).toBe(0);

    const listResult = await runCli(["incidents", "list", "--json"], {
      shell,
      history
    });
    expect(JSON.parse(listResult.stdout).incidents).toHaveLength(1);

    const resetResult = await runCli(["demo", "reset", "--json"], {
      shell,
      history
    });
    expect(resetResult.exitCode).toBe(0);

    const emptyListResult = await runCli(["incidents", "list", "--json"], {
      shell,
      history
    });
    expect(JSON.parse(emptyListResult.stdout).incidents).toHaveLength(0);
  });

  test("daemon serve starts the local API server", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({});

    const result = await runCli(["daemon", "serve", "--port", "0"], {
      shell,
      history
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("API server listening");
    result.server?.stop(true);
  });

  test("demo up surfaces docker compose startup failures", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "docker compose -f demo/docker-compose.yml up -d": {
        exitCode: 1,
        stderr: "compose failed"
      }
    });

    const result = await runCli(["demo", "up", "--json"], {
      shell,
      history
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("compose failed");
  });

  test("demo break surfaces unhealthy injection failures", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "docker exec clawion-demo-api sh -lc 'touch /tmp/clawion-break'": {
        exitCode: 1,
        stderr: "container not running"
      }
    });

    const result = await runCli(["demo", "break", "--json"], {
      shell,
      history
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("container not running");
  });

  test("demo reset surfaces cleanup failures", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "docker compose -f demo/docker-compose.yml down -v": {
        exitCode: 1,
        stderr: "cleanup failed"
      }
    });

    const result = await runCli(["demo", "reset", "--json"], {
      shell,
      history
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("cleanup failed");
  });

  test("demo lifecycle commands report stack transitions and reset clears incidents", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "docker compose -f demo/docker-compose.yml up -d": {
        exitCode: 0,
        stdout: "started"
      },
      "docker exec clawion-demo-api sh -lc 'touch /tmp/clawion-break'": {
        exitCode: 0,
        stdout: ""
      },
      "docker compose -f demo/docker-compose.yml down -v": {
        exitCode: 0,
        stdout: "stopped"
      }
    });

    const upResult = await runCli(["demo", "up", "--json"], {
      shell,
      history
    });
    expect(upResult.exitCode).toBe(0);
    expect(JSON.parse(upResult.stdout)).toMatchObject({
      ok: true,
      stack: "started",
      composeFile: "demo/docker-compose.yml"
    });

    const breakResult = await runCli(["demo", "break", "--json"], {
      shell,
      history
    });
    expect(breakResult.exitCode).toBe(0);
    expect(JSON.parse(breakResult.stdout)).toMatchObject({
      ok: true,
      scenario: "docker-unhealthy",
      container: "clawion-demo-api"
    });

    const injectResult = await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history
    });
    expect(injectResult.exitCode).toBe(0);

    const listBeforeReset = await runCli(["incidents", "list", "--json"], {
      shell,
      history
    });
    expect(JSON.parse(listBeforeReset.stdout).incidents).toHaveLength(1);

    const resetResult = await runCli(["demo", "reset", "--json"], {
      shell,
      history
    });
    expect(resetResult.exitCode).toBe(0);
    expect(JSON.parse(resetResult.stdout)).toMatchObject({
      ok: true,
      stack: "stopped",
      composeFile: "demo/docker-compose.yml"
    });

    const listAfterReset = await runCli(["incidents", "list", "--json"], {
      shell,
      history
    });
    expect(JSON.parse(listAfterReset.stdout).incidents).toHaveLength(0);
  });

  test("run/approve/history commands support approval-gated jobs", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "systemctl is-active 'nginx'": { exitCode: 0, stdout: "active" },
      "systemctl restart 'nginx'": { exitCode: 0, stdout: "" }
    });

    const runResult = await runCli(["run", "systemd.restart_failed_unit", "--unit", "nginx", "--json"], {
      shell,
      history
    });

    expect(runResult.exitCode).toBe(0);
    const pending = JSON.parse(runResult.stdout);
    expect(pending.decision).toBe("pending-approval");

    const approveResult = await runCli(["approve", pending.id, "--json"], {
      shell,
      history
    });

    expect(approveResult.exitCode).toBe(0);
    const approved = JSON.parse(approveResult.stdout);
    expect(approved.decision).toBe("executed");

    const historyResult = await runCli(["history", "--json"], {
      shell,
      history
    });
    const historyPayload = JSON.parse(historyResult.stdout);
    expect(historyPayload.records).toHaveLength(2);
  });

  test("init, llm test, feishu verify, and daemon install drive the config-backed workflow", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "clawion-cli-"));
    const configPath = join(tempDir, "clawion.json");
    const unitPath = join(tempDir, "clawion.service");
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "docker --version": { exitCode: 0, stdout: "Docker version 27.0.0" },
      "systemctl --version": { exitCode: 0, stdout: "systemd 255" },
      "nginx -v": { exitCode: 0, stderr: "nginx version: nginx/1.24.0" }
    });
    const feishu = new NoopFeishuChannel();
    const llm: IncidentAnalyzer = {
      async analyzeIncident() {
        throw new Error("not used in this test");
      },
      async testConnection() {
        return {
          ok: true,
          provider: "openai-compatible",
          model: "gpt-4.1-mini",
          summary: "connectivity ok"
        };
      }
    };

    try {
      const initResult = await runCli(["init", "--config", configPath, "--json"], {
        shell,
        history,
        llm,
        feishu
      });
      expect(initResult.exitCode).toBe(0);
      expect(existsSync(configPath)).toBe(true);

      const connectResult = await runCli(
        [
          "channels",
          "feishu",
          "connect",
          "--config",
          configPath,
          "--app-id",
          "cli_demo",
          "--app-secret",
          "secret_demo",
          "--target",
          "chat_id:oc_demo_ops",
          "--callback-token",
          "verify_demo",
          "--encrypt-key",
          "encrypt_demo",
          "--json"
        ],
        {
          shell,
          history,
          llm,
          feishu
        }
      );
      expect(connectResult.exitCode).toBe(0);

      const llmTestResult = await runCli(["llm", "test", "--config", configPath, "--json"], {
        shell,
        history,
        llm,
        feishu
      });
      expect(JSON.parse(llmTestResult.stdout)).toMatchObject({
        ok: true,
        provider: "openai-compatible"
      });

      const verifyResult = await runCli(["channels", "feishu", "verify", "--config", configPath, "--json"], {
        shell,
        history,
        llm,
        feishu
      });
      expect(verifyResult.exitCode).toBe(0);
      expect(JSON.parse(verifyResult.stdout).receipt.messageId).toContain("feishu-");

      const installResult = await runCli(
        ["daemon", "install", "--config", configPath, "--output", unitPath, "--json"],
        {
          shell,
          history,
          llm,
          feishu
        }
      );
      expect(installResult.exitCode).toBe(0);
      expect(readFileSync(unitPath, "utf8")).toContain("ExecStart=");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
