import type { ExecutionPolicy, Finding, PlaybookManifest } from "../domain/types.ts";

export function decideExecutionPolicy(finding: Finding, manifest: PlaybookManifest): ExecutionPolicy {
  if (manifest.approvals.required || manifest.riskTier === "critical" || finding.severity === "critical") {
    return {
      mode: "approval-required",
      allowedCommands: manifest.allowedCommands,
      allowedPaths: manifest.allowedPaths,
      timeoutMs: 30_000,
      requiresApproval: true,
      cooldownMs: 300_000
    };
  }

  if (manifest.id === "docker.restart_unhealthy_container" && finding.kind === "docker.container.unhealthy") {
    return {
      mode: "safe-auto",
      allowedCommands: manifest.allowedCommands,
      allowedPaths: manifest.allowedPaths,
      timeoutMs: 20_000,
      requiresApproval: false,
      cooldownMs: 60_000
    };
  }

  return {
    mode: "observe",
    allowedCommands: manifest.allowedCommands,
    allowedPaths: manifest.allowedPaths,
    timeoutMs: 15_000,
    requiresApproval: false,
    cooldownMs: 300_000
  };
}
