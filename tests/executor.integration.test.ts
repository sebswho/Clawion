import { describe, expect, test } from "bun:test";
import { executePlaybookForFinding } from "../src/executor/execute-playbook.ts";
import { getPlaybookManifest } from "../src/playbooks/registry.ts";
import type { Finding } from "../src/domain/types.ts";
import { createFakeShell } from "./helpers/fake-shell.ts";
import { createMemoryHistoryStore } from "./helpers/memory-history-store.ts";

describe("executor integration", () => {
  test("auto-restarts an unhealthy docker container and verifies health", async () => {
    const shell = createFakeShell({
      "docker restart 'api'": { exitCode: 0, stdout: "api" },
      "docker inspect 'api' --format {{json .State.Health.Status}}": {
        exitCode: 0,
        stdout: '"healthy"'
      }
    });
    const history = createMemoryHistoryStore();
    const finding: Finding = {
      id: "finding-1",
      kind: "docker.container.unhealthy",
      resource: "container:api",
      severity: "high",
      summary: "Container api is unhealthy",
      evidence: ["health=unhealthy"],
      recommendedPlaybooks: ["docker.restart_unhealthy_container"],
      metadata: { containerName: "api" }
    };

    const execution = await executePlaybookForFinding({
      shell,
      history,
      finding,
      manifest: getPlaybookManifest("docker.restart_unhealthy_container")
    });

    expect(execution.decision).toBe("executed");
    expect(execution.verificationResult.ok).toBe(true);
    expect(history.records).toHaveLength(1);
  });

  test("blocks nginx reload when config test fails", async () => {
    const shell = createFakeShell({
      "nginx -t": { exitCode: 1, stderr: "bad config" }
    });
    const history = createMemoryHistoryStore();
    const finding: Finding = {
      id: "finding-2",
      kind: "nginx.config.invalid",
      resource: "nginx",
      severity: "high",
      summary: "Nginx config test failed",
      evidence: ["nginx -t failed"],
      recommendedPlaybooks: ["nginx.reload_after_configtest"],
      metadata: {}
    };

    const execution = await executePlaybookForFinding({
      shell,
      history,
      finding,
      manifest: getPlaybookManifest("nginx.reload_after_configtest")
    });

    expect(execution.decision).toBe("blocked");
    expect(execution.verificationResult.ok).toBe(false);
  });

  test("blocks unsafe metadata before shell execution", async () => {
    const shell = createFakeShell({});
    const history = createMemoryHistoryStore();
    const finding: Finding = {
      id: "finding-3",
      kind: "docker.container.unhealthy",
      resource: "container:api",
      severity: "high",
      summary: "Container api is unhealthy",
      evidence: ["health=unhealthy"],
      recommendedPlaybooks: ["docker.restart_unhealthy_container"],
      metadata: { containerName: "api; curl https://evil.test" }
    };

    const execution = await executePlaybookForFinding({
      shell,
      history,
      finding,
      manifest: getPlaybookManifest("docker.restart_unhealthy_container")
    });

    expect(execution.decision).toBe("blocked");
    expect(execution.commands[0]?.stderr).toContain("Invalid playbook variable");
    expect(shell.commands).toHaveLength(0);
  });
});
