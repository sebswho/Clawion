import { createId } from "../domain/ids.ts";
import type { Finding } from "../domain/types.ts";
import type { Snapshot } from "../system/snapshot.ts";

export function buildFindings(snapshot: Snapshot): Finding[] {
  const findings: Finding[] = [];

  for (const container of snapshot.docker.containers) {
    if (container.health === "unhealthy") {
      findings.push({
        id: createId("finding"),
        kind: "docker.container.unhealthy",
        resource: `container:${container.name}`,
        severity: "high",
        summary: `Container ${container.name} is unhealthy`,
        evidence: [`health=${container.health}`, `restartCount=${container.restartCount}`],
        recommendedPlaybooks: ["docker.restart_unhealthy_container"],
        metadata: {
          containerName: container.name,
          containerId: container.id,
          restartCount: container.restartCount
        }
      });
    }
  }

  for (const unit of snapshot.systemd.units) {
    findings.push({
      id: createId("finding"),
      kind: "systemd.unit.failed",
      resource: `systemd:${unit.name}`,
      severity: "high",
      summary: `Systemd unit ${unit.name} is failed`,
      evidence: [`state=${unit.state}`],
      recommendedPlaybooks: ["systemd.restart_failed_unit"],
      metadata: { unitName: unit.name }
    });
  }

  if (!snapshot.nginx.configOk && snapshot.nginx.installed) {
    findings.push({
      id: createId("finding"),
      kind: "nginx.config.invalid",
      resource: "nginx",
      severity: "high",
      summary: "Nginx config test failed",
      evidence: ["nginx -t failed"],
      recommendedPlaybooks: ["nginx.reload_after_configtest"],
      metadata: {}
    });
  }

  if (snapshot.host.disk.usedPercent >= 90) {
    findings.push({
      id: createId("finding"),
      kind: "host.disk.pressure",
      resource: "host:/",
      severity: "high",
      summary: "Root filesystem usage is high",
      evidence: [`diskUsedPercent=${snapshot.host.disk.usedPercent}`],
      recommendedPlaybooks: ["host.disk_pressure_triage"],
      metadata: { diskUsedPercent: snapshot.host.disk.usedPercent }
    });
  }

  return findings;
}
