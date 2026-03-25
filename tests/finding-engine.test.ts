import { describe, expect, test } from "bun:test";
import { buildFindings } from "../src/findings/engine.ts";
import type { Snapshot } from "../src/system/snapshot.ts";

describe("finding engine", () => {
  test("creates a docker unhealthy finding with evidence and recommended playbook", () => {
    const snapshot: Snapshot = {
      collectedAt: "2026-03-25T00:00:00.000Z",
      docker: {
        installed: true,
        containers: [
          {
            id: "abc123",
            name: "api",
            state: "running",
            health: "unhealthy",
            restartCount: 2
          }
        ]
      },
      systemd: { units: [] },
      nginx: { installed: true, configOk: true },
      host: {
        disk: { usedPercent: 48 },
        memory: { usedPercent: 37 }
      },
      probes: []
    };

    const findings = buildFindings(snapshot);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: "docker.container.unhealthy",
      resource: "container:api",
      recommendedPlaybooks: ["docker.restart_unhealthy_container"]
    });
    expect(findings[0].evidence).toContainEqual("health=unhealthy");
  });
});
