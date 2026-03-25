import type { ExecutionRecord, HistoryStore } from "../domain/types.ts";
import { buildFindings } from "../findings/engine.ts";
import { executePlaybookForFinding } from "../executor/execute-playbook.ts";
import { getPlaybookManifest } from "../playbooks/registry.ts";
import { decideExecutionPolicy } from "../policy/engine.ts";
import type { ShellAdapter } from "../system/shell.ts";
import { collectSnapshot } from "../collectors/snapshot.ts";

interface DaemonOptions {
  shell: ShellAdapter;
  history: HistoryStore;
}

export async function runHeartbeatOnce(options: DaemonOptions): Promise<{
  findings: ReturnType<typeof buildFindings>;
  executions: ExecutionRecord[];
}> {
  const snapshot = await collectSnapshot(options.shell);
  const findings = buildFindings(snapshot);
  const executions: ExecutionRecord[] = [];

  for (const finding of findings) {
    const playbookId = finding.recommendedPlaybooks[0];
    if (!playbookId) {
      continue;
    }

    const manifest = getPlaybookManifest(playbookId);
    const policy = decideExecutionPolicy(finding, manifest);
    if (policy.mode !== "safe-auto") {
      continue;
    }

    executions.push(
      await executePlaybookForFinding({
        shell: options.shell,
        history: options.history,
        finding,
        manifest
      })
    );
  }

  return { findings, executions };
}
