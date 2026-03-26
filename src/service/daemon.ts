import type { ClawionStore, ExecutionRecord, Incident } from "../domain/types.ts";
import { buildFindings } from "../findings/engine.ts";
import { processFindingIntoIncident } from "../incidents/orchestrator.ts";
import type { IncidentAnalyzer } from "../llm/analyzer.ts";
import type { ShellAdapter } from "../system/shell.ts";
import { collectSnapshot } from "../collectors/snapshot.ts";
import type { FeishuChannel } from "../channels/feishu.ts";

interface DaemonOptions {
  shell: ShellAdapter;
  store: ClawionStore;
  feishu: FeishuChannel;
  llm?: IncidentAnalyzer;
}

export async function runHeartbeatOnce(options: DaemonOptions): Promise<{
  findings: ReturnType<typeof buildFindings>;
  incidents: Incident[];
  executions: ExecutionRecord[];
}> {
  const snapshot = await collectSnapshot(options.shell);
  const findings = buildFindings(snapshot);
  const incidents: Incident[] = [];
  const executions: ExecutionRecord[] = [];

  for (const finding of findings) {
    const result = await processFindingIntoIncident({
      shell: options.shell,
      store: options.store,
      feishu: options.feishu,
      finding,
      llm: options.llm
    });
    if (!result) {
      continue;
    }
    incidents.push(result.incident);
    if (result.execution) {
      executions.push(result.execution);
    }
  }

  return { findings, incidents, executions };
}
