import { describe, expect, test } from "bun:test";
import { decideExecutionPolicy } from "../src/policy/engine.ts";
import type { Finding } from "../src/domain/types.ts";
import { getPlaybookManifest } from "../src/playbooks/registry.ts";

describe("policy engine", () => {
  test("marks docker unhealthy restart as safe-auto with restricted commands", () => {
    const finding: Finding = {
      id: "finding-1",
      kind: "docker.container.unhealthy",
      resource: "container:api",
      severity: "high",
      summary: "Container api is unhealthy",
      evidence: ["health=unhealthy", "restartCount=2"],
      recommendedPlaybooks: ["docker.restart_unhealthy_container"],
      metadata: { containerName: "api" }
    };

    const manifest = getPlaybookManifest("docker.restart_unhealthy_container");
    const policy = decideExecutionPolicy(finding, manifest);

    expect(policy.mode).toBe("safe-auto");
    expect(policy.requiresApproval).toBe(false);
    expect(policy.allowedCommands).toEqual(["docker"]);
    expect(policy.allowedPaths).toEqual([]);
  });

  test("marks project restore as approval-required and never safe-auto", () => {
    const finding: Finding = {
      id: "finding-2",
      kind: "manual.restore.requested",
      resource: "project",
      severity: "critical",
      summary: "Project restore requested",
      evidence: ["operator initiated restore"],
      recommendedPlaybooks: ["backup.restore_project"],
      metadata: {}
    };

    const manifest = getPlaybookManifest("backup.restore_project");
    const policy = decideExecutionPolicy(finding, manifest);

    expect(policy.mode).toBe("approval-required");
    expect(policy.requiresApproval).toBe(true);
  });
});
