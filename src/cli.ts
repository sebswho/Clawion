import { collectSnapshot } from "./collectors/snapshot.ts";
import type { DoctorReport, ExecutionRecord, Finding, HistoryStore, PlaybookManifest } from "./domain/types.ts";
import { buildFindings } from "./findings/engine.ts";
import { executePlaybookForFinding, approvePendingExecution } from "./executor/execute-playbook.ts";
import { runDoctor } from "./doctor/run-doctor.ts";
import { FileHistoryStore } from "./history/file-history-store.ts";
import { getPlaybookManifest, listPlaybooks } from "./playbooks/registry.ts";
import { runHeartbeatOnce } from "./service/daemon.ts";
import { createBunShell, type ShellAdapter } from "./system/shell.ts";

export interface CliDependencies {
  shell: ShellAdapter;
  history: HistoryStore;
}

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function parseFlags(args: string[]): { positional: string[]; json: boolean } {
  return {
    positional: args.filter((arg) => arg !== "--json"),
    json: args.includes("--json")
  };
}

function renderResult(json: boolean, payload: unknown, text: string): CliResult {
  return {
    exitCode: 0,
    stdout: json ? JSON.stringify(payload, null, 2) : text,
    stderr: ""
  };
}

function renderError(error: unknown): CliResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    exitCode: 1,
    stdout: "",
    stderr: message
  };
}

function summarizeStatus(findings: Finding[], executions: ExecutionRecord[]): string {
  const lines = [
    `Findings: ${findings.length}`,
    `Auto executions: ${executions.length}`
  ];
  return lines.join("\n");
}

function summarizeFindings(findings: Finding[]): string {
  if (findings.length === 0) {
    return "No findings";
  }

  return findings.map((finding) => `${finding.kind} ${finding.resource} ${finding.summary}`).join("\n");
}

function summarizeDoctor(report: DoctorReport): string {
  return report.checks.map((check) => `${check.ok ? "OK" : "FAIL"} ${check.id} ${check.summary}`).join("\n");
}

function summarizeHistory(records: ExecutionRecord[]): string {
  if (records.length === 0) {
    return "No history records";
  }
  return records
    .map((record) => `${record.id} ${record.playbookId} ${record.decision} ${record.verificationResult.summary}`)
    .join("\n");
}

function readOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  return args[index + 1];
}

function buildManualFinding(playbook: PlaybookManifest, args: string[]): Finding {
  const containerName = readOption(args, "--container");
  const unitName = readOption(args, "--unit");
  const targetUrl = readOption(args, "--url");

  const metadata: Finding["metadata"] = {};
  if (containerName) {
    metadata.containerName = containerName;
  }
  if (unitName) {
    metadata.unitName = unitName;
  }
  if (targetUrl) {
    metadata.targetUrl = targetUrl;
  }

  return {
    id: `manual-${playbook.id}`,
    kind: `manual.${playbook.id}`,
    resource: containerName ? `container:${containerName}` : unitName ? `systemd:${unitName}` : playbook.domain,
    severity: playbook.riskTier === "critical" ? "critical" : playbook.riskTier === "high" ? "high" : "medium",
    summary: `Manual run requested for ${playbook.id}`,
    evidence: ["operator initiated run"],
    recommendedPlaybooks: [playbook.id],
    metadata
  };
}

export async function runCli(args: string[], dependencies?: Partial<CliDependencies>): Promise<CliResult> {
  const deps: CliDependencies = {
    shell: dependencies?.shell ?? createBunShell(),
    history: dependencies?.history ?? new FileHistoryStore()
  };

  const { positional, json } = parseFlags(args);
  const [command, ...rest] = positional;

  try {
    switch (command) {
      case "doctor": {
        const report = await runDoctor({
          shell: deps.shell,
          sudoCommands: ["systemctl restart nginx", "docker restart api"]
        });
        return renderResult(json, report, summarizeDoctor(report));
      }
      case "status": {
        const run = await runHeartbeatOnce(deps);
        return renderResult(json, run, summarizeStatus(run.findings, run.executions));
      }
      case "findings": {
        const snapshot = await collectSnapshot(deps.shell);
        const findings = buildFindings(snapshot);
        return renderResult(json, { findings }, summarizeFindings(findings));
      }
      case "run": {
        const playbookId = rest[0];
        if (!playbookId) {
          throw new Error("Missing playbook id");
        }
        const manifest = getPlaybookManifest(playbookId);
        const finding = buildManualFinding(manifest, rest);
        const execution = await executePlaybookForFinding({
          shell: deps.shell,
          history: deps.history,
          finding,
          manifest
        });
        return renderResult(json, execution, `${execution.decision} ${execution.playbookId}`);
      }
      case "approve": {
        const jobId = rest[0];
        if (!jobId) {
          throw new Error("Missing job id");
        }
        const execution = await approvePendingExecution(jobId, deps.shell, deps.history, getPlaybookManifest);
        return renderResult(json, execution, `${execution.decision} ${execution.playbookId}`);
      }
      case "history": {
        const records = await deps.history.list();
        return renderResult(json, { records }, summarizeHistory(records));
      }
      case "daemon": {
        const run = await runHeartbeatOnce(deps);
        return renderResult(json, run, summarizeStatus(run.findings, run.executions));
      }
      case "playbooks": {
        const playbooks = listPlaybooks();
        return renderResult(json, { playbooks }, playbooks.map((playbook) => playbook.id).join("\n"));
      }
      default:
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Unknown command: ${command ?? "(none)"}`
        };
    }
  } catch (error) {
    return renderError(error);
  }
}

if (import.meta.main) {
  const result = await runCli(Bun.argv.slice(2));
  if (result.stdout) {
    console.log(result.stdout);
  }
  if (result.stderr) {
    console.error(result.stderr);
  }
  process.exit(result.exitCode);
}
