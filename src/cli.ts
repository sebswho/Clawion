import { createId } from "./domain/ids.ts";
import type {
  ClawionStore,
  DoctorReport,
  ExecutionRecord,
  FeishuConfig,
  Finding,
  Incident,
  PlaybookManifest,
  Severity
} from "./domain/types.ts";
import { buildFindings } from "./findings/engine.ts";
import { startApiServer } from "./api/server.ts";
import { approvePendingExecution, executePlaybookForFinding } from "./executor/execute-playbook.ts";
import { runDoctor } from "./doctor/run-doctor.ts";
import { FileHistoryStore } from "./history/file-history-store.ts";
import { approveIncident, rejectIncident, renderIncidentReplay, snoozeIncident } from "./incidents/orchestrator.ts";
import { getPlaybookManifest, listPlaybooks } from "./playbooks/registry.ts";
import { runHeartbeatOnce } from "./service/daemon.ts";
import { createBunShell, type ShellAdapter } from "./system/shell.ts";
import { collectSnapshot } from "./collectors/snapshot.ts";
import { NoopFeishuChannel, type FeishuChannel } from "./channels/feishu.ts";

export interface CliDependencies {
  shell: ShellAdapter;
  store: ClawionStore;
  history?: ClawionStore;
  feishu: FeishuChannel;
}

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  server?: BunServer;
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

function summarizeStatus(findings: Finding[], incidents: Incident[], executions: ExecutionRecord[]): string {
  return [`Findings: ${findings.length}`, `Incidents: ${incidents.length}`, `Auto executions: ${executions.length}`].join("\n");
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

function summarizeIncidents(incidents: Incident[]): string {
  if (incidents.length === 0) {
    return "No incidents";
  }

  return incidents.map((incident) => `${incident.id} ${incident.status} ${incident.summary}`).join("\n");
}

function readOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  return args[index + 1];
}

function readMultiOption(args: string[], name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name && args[index + 1]) {
      values.push(args[index + 1] as string);
    }
  }
  return values;
}

function requireOption(args: string[], name: string): string {
  const value = readOption(args, name);
  if (!value) {
    throw new Error(`Missing required option: ${name}`);
  }
  return value;
}

function parseSeverity(value: string | undefined): Severity {
  if (value === "low" || value === "medium" || value === "high" || value === "critical") {
    return value;
  }
  return "medium";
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

function buildDemoIncident(scenario: string): Incident {
  const createdAt = new Date().toISOString();
  const requiresApproval = scenario === "systemd-failed";
  const playbookId = requiresApproval ? "systemd.restart_failed_unit" : "docker.restart_unhealthy_container";
  const resource = requiresApproval ? "systemd:nginx.service" : "container:api";
  const summary = requiresApproval ? "Systemd unit nginx.service is failed" : "Container api is unhealthy";

  return {
    id: createId("incident"),
    fingerprint: `demo:${scenario}`,
    status: requiresApproval ? "waiting-approval" : "resolved",
    severity: "high",
    resource,
    service: requiresApproval ? "systemd" : "docker",
    summary,
    createdAt,
    updatedAt: createdAt,
    signal: {
      id: createId("signal"),
      findingId: createId("finding"),
      kind: scenario,
      resource,
      severity: "high",
      summary,
      evidence: requiresApproval ? ["state=failed"] : ["health=unhealthy", "restartCount=2"],
      metadata: requiresApproval ? { unitName: "nginx.service" } : { containerName: "api" },
      observedAt: createdAt
    },
    sourceFinding: {
      id: createId("finding"),
      kind: requiresApproval ? "systemd.unit.failed" : "docker.container.unhealthy",
      resource,
      severity: "high",
      summary,
      evidence: requiresApproval ? ["state=failed"] : ["health=unhealthy", "restartCount=2"],
      recommendedPlaybooks: [playbookId],
      metadata: requiresApproval ? { unitName: "nginx.service" } : { containerName: "api", restartCount: 2 }
    },
    hypothesis: {
      id: createId("hypothesis"),
      summary: `Demo scenario for ${playbookId}`,
      confidence: "high",
      reasoning: "Seeded by clawion demo inject."
    },
    proposal: {
      playbookId,
      riskTier: requiresApproval ? "high" : "medium",
      requiresApproval,
      blastRadius: requiresApproval
        ? "Restarting nginx.service can briefly interrupt traffic."
        : "Restarting api briefly affects only that container.",
      whySafe: requiresApproval
        ? "The restart is scoped to one systemd unit."
        : "The restart is scoped to one unhealthy container.",
      operatorExplanation: requiresApproval
        ? "Demo incident requires approval before the unit restart."
        : "Demo incident shows an automatically handled container restart.",
      cooldownMs: requiresApproval ? 300_000 : 60_000
    },
    approvalRequest: requiresApproval
      ? {
          id: createId("approval"),
          status: "pending",
          channel: "feishu",
          requestedAt: createdAt
        }
      : undefined,
    postmortem: !requiresApproval
      ? {
          generatedAt: createdAt,
          summary: `${summary} was automatically remediated in demo mode`,
          rootCause: "Demo injection",
          impact: "No real infrastructure was changed.",
          actionsTaken: ["Generated sample incident replay"],
          followUps: ["Replace demo data with live host integration"]
        }
      : undefined,
    timeline: [
      {
        id: createId("timeline"),
        kind: "incident.created",
        occurredAt: createdAt,
        title: "Incident created",
        body: summary,
        metadata: {}
      }
    ]
  };
}

function buildFeishuConfig(args: string[]): FeishuConfig {
  return {
    appId: requireOption(args, "--app-id"),
    appSecret: requireOption(args, "--app-secret"),
    domain: readOption(args, "--domain") === "lark" ? "lark" : "feishu",
    tenantMode: readOption(args, "--tenant-mode") === "global" ? "global" : "china",
    defaultChatTarget: requireOption(args, "--target"),
    approvalOperators: readMultiOption(args, "--approval-operator"),
    quietHours: readOption(args, "--quiet-start") && readOption(args, "--quiet-end")
      ? {
          start: requireOption(args, "--quiet-start"),
          end: requireOption(args, "--quiet-end")
        }
      : undefined,
    severityThreshold: parseSeverity(readOption(args, "--severity-threshold")),
    dedupeWindowMs: Number(readOption(args, "--dedupe-window-ms") ?? "300000")
  };
}

async function handleIncidentsCommand(
  json: boolean,
  args: string[],
  store: ClawionStore
): Promise<CliResult> {
  const [subcommand, id] = args;

  switch (subcommand) {
    case "list": {
      const incidents = await store.listIncidents();
      return renderResult(json, { incidents }, summarizeIncidents(incidents));
    }
    case "show": {
      if (!id) {
        throw new Error("Missing incident id");
      }
      const incident = await store.getIncident(id);
      if (!incident) {
        throw new Error(`Incident not found: ${id}`);
      }
      return renderResult(json, { incident }, `${incident.id} ${incident.status} ${incident.summary}`);
    }
    case "replay": {
      if (!id) {
        throw new Error("Missing incident id");
      }
      const incident = await store.getIncident(id);
      if (!incident) {
        throw new Error(`Incident not found: ${id}`);
      }
      return renderResult(json, { incident, replay: renderIncidentReplay(incident) }, renderIncidentReplay(incident));
    }
    default:
      throw new Error(`Unknown incidents subcommand: ${subcommand ?? "(none)"}`);
  }
}

async function handleApprovalsCommand(
  json: boolean,
  args: string[],
  dependencies: { shell: ShellAdapter; store: ClawionStore; feishu: FeishuChannel }
): Promise<CliResult> {
  const [subcommand, incidentId] = args;
  if (!incidentId) {
    throw new Error("Missing incident id");
  }

  switch (subcommand) {
    case "approve": {
      const payload = await approveIncident({
        incidentId,
        shell: dependencies.shell,
        store: dependencies.store,
        feishu: dependencies.feishu
      });
      return renderResult(json, payload, `${payload.incident.id} ${payload.incident.status}`);
    }
    case "reject": {
      const incident = await rejectIncident({
        incidentId,
        store: dependencies.store
      });
      return renderResult(json, { incident }, `${incident.id} ${incident.status}`);
    }
    case "snooze": {
      const incident = await snoozeIncident({
        incidentId,
        store: dependencies.store
      });
      return renderResult(json, { incident }, `${incident.id} ${incident.status}`);
    }
    default:
      throw new Error(`Unknown approvals subcommand: ${subcommand ?? "(none)"}`);
  }
}

async function handleFeishuCommand(json: boolean, args: string[], store: ClawionStore): Promise<CliResult> {
  const [channel, subcommand, ...rest] = args;
  if (channel !== "feishu" || subcommand !== "connect") {
    throw new Error(`Unknown channels subcommand: ${(channel ?? "") + " " + (subcommand ?? "")}`.trim());
  }
  if (!store.saveFeishuConfig) {
    throw new Error("Configured store does not support Feishu configuration");
  }

  const config = buildFeishuConfig(rest);
  await store.saveFeishuConfig(config);
  return renderResult(json, { config }, `Feishu config saved for ${config.defaultChatTarget}`);
}

async function handleDemoCommand(json: boolean, args: string[], store: ClawionStore): Promise<CliResult> {
  const [subcommand, scenario] = args;
  switch (subcommand) {
    case "up":
      if (store.clearIncidents) {
        await store.clearIncidents();
      }
      return renderResult(json, { ok: true }, "Demo mode ready");
    case "inject": {
      if (!scenario) {
        throw new Error("Missing demo scenario");
      }
      const incident = buildDemoIncident(scenario);
      await store.upsertIncident(incident);
      return renderResult(json, { incident }, `Demo incident injected: ${incident.id}`);
    }
    case "reset":
      if (store.clearIncidents) {
        await store.clearIncidents();
      }
      return renderResult(json, { ok: true }, "Demo incidents cleared");
    default:
      throw new Error(`Unknown demo subcommand: ${subcommand ?? "(none)"}`);
  }
}

export async function runCli(
  args: string[],
  dependencies?: Partial<CliDependencies> & { history?: ClawionStore }
): Promise<CliResult> {
  const store = dependencies?.store ?? dependencies?.history ?? new FileHistoryStore();
  const deps: CliDependencies = {
    shell: dependencies?.shell ?? createBunShell(),
    store,
    history: store,
    feishu: dependencies?.feishu ?? new NoopFeishuChannel()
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
        const run = await runHeartbeatOnce({
          shell: deps.shell,
          store: deps.store,
          feishu: deps.feishu
        });
        return renderResult(json, run, summarizeStatus(run.findings, run.incidents, run.executions));
      }
      case "findings": {
        const snapshot = await collectSnapshot(deps.shell);
        const findings = buildFindings(snapshot);
        return renderResult(json, { findings }, summarizeFindings(findings));
      }
      case "incidents":
        return handleIncidentsCommand(json, rest, deps.store);
      case "approvals":
        return handleApprovalsCommand(json, rest, deps);
      case "channels":
        return handleFeishuCommand(json, rest, deps.store);
      case "demo":
        return handleDemoCommand(json, rest, deps.store);
      case "run": {
        const playbookId = rest[0];
        if (!playbookId) {
          throw new Error("Missing playbook id");
        }
        const manifest = getPlaybookManifest(playbookId);
        const finding = buildManualFinding(manifest, rest);
        const execution = await executePlaybookForFinding({
          shell: deps.shell,
          history: deps.store,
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
        const execution = await approvePendingExecution(jobId, deps.shell, deps.store, getPlaybookManifest);
        return renderResult(json, execution, `${execution.decision} ${execution.playbookId}`);
      }
      case "history": {
        const records = await deps.store.list();
        return renderResult(json, { records }, summarizeHistory(records));
      }
      case "daemon": {
        if (rest[0] === "serve") {
          const port = Number(readOption(rest, "--port") ?? "8787");
          const server = startApiServer(port, {
            shell: deps.shell,
            store: deps.store,
            feishu: deps.feishu
          });
          return {
            exitCode: 0,
            stdout: `API server listening on http://127.0.0.1:${server.port}`,
            stderr: "",
            server
          };
        }

        const run = await runHeartbeatOnce({
          shell: deps.shell,
          store: deps.store,
          feishu: deps.feishu
        });
        return renderResult(json, run, summarizeStatus(run.findings, run.incidents, run.executions));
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
  if (!result.server) {
    process.exit(result.exitCode);
  }
}
