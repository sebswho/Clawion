import { describe, expect, test } from "bun:test";
import { runCli } from "../src/cli.ts";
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
      "docker restart api": { exitCode: 0, stdout: "api" },
      "docker inspect api --format {{json .State.Health.Status}}": { exitCode: 0, stdout: '"healthy"' }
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

  test("run/approve/history commands support approval-gated jobs", async () => {
    const history = createMemoryHistoryStore();
    const shell = createFakeShell({
      "systemctl is-active nginx": { exitCode: 0, stdout: "active" },
      "systemctl restart nginx": { exitCode: 0, stdout: "" }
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
});
