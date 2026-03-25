import type { PlaybookManifest } from "../domain/types.ts";

const PLAYBOOKS: Record<string, PlaybookManifest> = {
  "host.disk_pressure_triage": {
    id: "host.disk_pressure_triage",
    domain: "host",
    riskTier: "low",
    supportedOs: ["debian", "ubuntu"],
    summary: "Collect root filesystem pressure evidence",
    allowedCommands: ["df", "du"],
    allowedPaths: ["/var/log", "/tmp"],
    prechecks: [{ command: "df -h /", description: "Show root filesystem usage" }],
    steps: [{ command: "du -sh /var/log/* 2>/dev/null | sort -h | tail -n 10", description: "Inspect largest log directories" }],
    verify: [{ command: "df -h /", description: "Re-check root filesystem usage" }],
    rollback: [],
    approvals: { required: false }
  },
  "systemd.restart_failed_unit": {
    id: "systemd.restart_failed_unit",
    domain: "systemd",
    riskTier: "high",
    supportedOs: ["debian", "ubuntu"],
    summary: "Restart a failed systemd unit after checking current state",
    allowedCommands: ["systemctl"],
    allowedPaths: [],
    prechecks: [{ command: "systemctl is-active {{unitName}}", description: "Check current unit state" }],
    steps: [{ command: "systemctl restart {{unitName}}", description: "Restart the failed unit" }],
    verify: [{ command: "systemctl is-active {{unitName}}", description: "Verify the unit is active" }],
    rollback: [{ command: "systemctl status {{unitName}} --no-pager", description: "Capture unit state for manual rollback" }],
    approvals: { required: true, confirmationText: "I understand restarting the unit may disrupt traffic." }
  },
  "docker.restart_unhealthy_container": {
    id: "docker.restart_unhealthy_container",
    domain: "docker",
    riskTier: "medium",
    supportedOs: ["debian", "ubuntu"],
    summary: "Restart an unhealthy Docker container and verify it recovers",
    allowedCommands: ["docker"],
    allowedPaths: [],
    prechecks: [],
    steps: [{ command: "docker restart {{containerName}}", description: "Restart the unhealthy container" }],
    verify: [{ command: "docker inspect {{containerName}} --format {{json .State.Health.Status}}", description: "Verify container health is healthy" }],
    rollback: [{ command: "docker logs --tail 100 {{containerName}}", description: "Capture recent container logs if restart does not recover" }],
    approvals: { required: false }
  },
  "docker.reclaim_logs_or_unused_images": {
    id: "docker.reclaim_logs_or_unused_images",
    domain: "docker",
    riskTier: "high",
    supportedOs: ["debian", "ubuntu"],
    summary: "Reclaim Docker disk usage by pruning safe targets",
    allowedCommands: ["docker"],
    allowedPaths: [],
    prechecks: [{ command: "docker system df", description: "Inspect Docker disk usage" }],
    steps: [{ command: "docker image prune -f", description: "Prune unused images" }],
    verify: [{ command: "docker system df", description: "Verify reclaimed Docker disk usage" }],
    rollback: [],
    approvals: { required: true, confirmationText: "I understand image pruning removes unused images." }
  },
  "nginx.reload_after_configtest": {
    id: "nginx.reload_after_configtest",
    domain: "nginx",
    riskTier: "medium",
    supportedOs: ["debian", "ubuntu"],
    summary: "Reload nginx only after config validation passes",
    allowedCommands: ["nginx", "systemctl"],
    allowedPaths: [],
    prechecks: [{ command: "nginx -t", description: "Validate nginx config before reload" }],
    steps: [{ command: "systemctl reload nginx", description: "Reload nginx" }],
    verify: [{ command: "systemctl is-active nginx", description: "Verify nginx is active" }],
    rollback: [{ command: "systemctl status nginx --no-pager", description: "Capture nginx service status" }],
    approvals: { required: false }
  },
  "site.upstream_502_triage": {
    id: "site.upstream_502_triage",
    domain: "site",
    riskTier: "low",
    supportedOs: ["debian", "ubuntu"],
    summary: "Collect evidence for an upstream 502 incident",
    allowedCommands: ["curl", "journalctl", "docker"],
    allowedPaths: [],
    prechecks: [],
    steps: [
      { command: "curl -I {{targetUrl}}", description: "Check upstream response headers" },
      { command: "journalctl -u nginx -n 100 --no-pager", description: "Read recent nginx logs" }
    ],
    verify: [],
    rollback: [],
    approvals: { required: false }
  },
  "backup.restore_project": {
    id: "backup.restore_project",
    domain: "backup",
    riskTier: "critical",
    supportedOs: ["debian", "ubuntu"],
    summary: "Restore a project backup with path allowlist validation",
    allowedCommands: ["tar", "sha256sum", "cp", "mkdir", "openclaw"],
    allowedPaths: ["workspace/*", "extensions/*", "skills/*", "prompts/*", "tools/*", "logs/*", "openclaw.json"],
    prechecks: [],
    steps: [],
    verify: [],
    rollback: [],
    approvals: { required: true, confirmationText: "我已知晓高风险并继续还原" }
  }
};

export function getPlaybookManifest(id: string): PlaybookManifest {
  const manifest = PLAYBOOKS[id];
  if (!manifest) {
    throw new Error(`Unknown playbook: ${id}`);
  }
  return manifest;
}

export function listPlaybooks(): PlaybookManifest[] {
  return Object.values(PLAYBOOKS);
}
