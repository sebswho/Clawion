import type { PlaybookManifest } from "../domain/types.ts";

const PLAYBOOKS: Record<string, PlaybookManifest> = {
  "host.disk_pressure_triage": {
    id: "host.disk_pressure_triage",
    domain: "host",
    riskTier: "low",
    supportedOs: ["debian", "ubuntu"],
    summary: "Collect root filesystem pressure evidence",
    blastRadius: "Read-only triage on the host filesystem and logs.",
    whySafe: "This runbook only gathers disk evidence and does not mutate host state.",
    operatorExplanation: "Clawion wants to inspect disk usage and large log directories before suggesting cleanup.",
    allowedCommands: ["df", "du"],
    allowedPaths: ["/var/log", "/tmp"],
    variables: {},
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
    blastRadius: "Restarting the unit can briefly interrupt traffic for the affected service.",
    whySafe: "Clawion performs a state precheck and only restarts the specific failed unit you approve.",
    operatorExplanation: "The service is already failed. Clawion can attempt a targeted restart after your approval.",
    allowedCommands: ["systemctl"],
    allowedPaths: [],
    variables: {
      unitName: {
        kind: "shell-token",
        maxLength: 128
      }
    },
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
    blastRadius: "Only the unhealthy container is restarted, which may briefly disrupt that service.",
    whySafe: "Clawion targets a single unhealthy container and verifies health before marking the incident resolved.",
    operatorExplanation: "The container health check is failing. Clawion can safely try a targeted restart first.",
    allowedCommands: ["docker"],
    allowedPaths: [],
    variables: {
      containerName: {
        kind: "shell-token",
        maxLength: 128
      }
    },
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
    blastRadius: "Unused Docker images are removed and future container starts may need to pull images again.",
    whySafe: "Clawion inspects Docker disk usage first and only prunes unused images, not running containers.",
    operatorExplanation: "Docker disk usage is high. Clawion can reclaim space by pruning unused images after approval.",
    allowedCommands: ["docker"],
    allowedPaths: [],
    variables: {},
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
    blastRadius: "Only nginx is reloaded, affecting incoming traffic handling for web requests.",
    whySafe: "Clawion runs nginx -t first and only reloads if the configuration validates successfully.",
    operatorExplanation: "Nginx looks unhealthy but the config can be validated before any reload is attempted.",
    allowedCommands: ["nginx", "systemctl"],
    allowedPaths: [],
    variables: {},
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
    blastRadius: "Read-only site and nginx diagnostics with no production mutation.",
    whySafe: "This runbook collects evidence only and does not restart or reload services.",
    operatorExplanation: "Users are seeing upstream failures. Clawion can gather the most relevant evidence first.",
    allowedCommands: ["curl", "journalctl", "docker"],
    allowedPaths: [],
    variables: {
      targetUrl: {
        kind: "url",
        maxLength: 2048
      }
    },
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
    blastRadius: "Project files inside the approved restore scope can be overwritten.",
    whySafe: "Clawion validates the restore path against a strict allowlist before any restore work proceeds.",
    operatorExplanation: "This is a high-risk restore operation and always requires an explicit operator decision.",
    allowedCommands: ["tar", "sha256sum", "cp", "mkdir", "openclaw"],
    allowedPaths: ["workspace/*", "extensions/*", "skills/*", "prompts/*", "tools/*", "logs/*", "openclaw.json"],
    variables: {},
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
