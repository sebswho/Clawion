import { createId } from "../domain/ids.ts";
import type {
  ClawionStore,
  ExecutionRecord,
  Finding,
  Incident,
  Postmortem,
  TimelineEvent,
  TimelineEventKind
} from "../domain/types.ts";
import { executePlaybookForFinding } from "../executor/execute-playbook.ts";
import { decideExecutionPolicy } from "../policy/engine.ts";
import { getPlaybookManifest } from "../playbooks/registry.ts";
import type { ShellAdapter } from "../system/shell.ts";
import type { FeishuCardReceipt, FeishuChannel } from "../channels/feishu.ts";

function nowIso(): string {
  return new Date().toISOString();
}

function createTimelineEvent(kind: TimelineEventKind, title: string, body: string): TimelineEvent {
  return {
    id: createId("timeline"),
    kind,
    occurredAt: nowIso(),
    title,
    body,
    metadata: {}
  };
}

function buildPostmortem(incident: Incident, execution?: ExecutionRecord): Postmortem {
  return {
    generatedAt: nowIso(),
    summary: `${incident.summary} on ${incident.resource}`,
    rootCause: incident.hypothesis.summary,
    impact: incident.proposal.blastRadius,
    actionsTaken: execution
      ? [`Executed ${incident.proposal.playbookId}`, execution.verificationResult.summary]
      : [`No action executed for incident status ${incident.status}`],
    followUps: incident.status === "blocked" ? ["Inspect verification evidence and logs before retrying."] : ["Keep the service under observation."]
  };
}

function buildIncident(finding: Finding): Incident | null {
  const playbookId = finding.recommendedPlaybooks[0];
  if (!playbookId) {
    return null;
  }

  const manifest = getPlaybookManifest(playbookId);
  const policy = decideExecutionPolicy(finding, manifest);
  const createdAt = nowIso();

  const incident: Incident = {
    id: createId("incident"),
    fingerprint: `${finding.kind}:${finding.resource}:${playbookId}`,
    status: policy.requiresApproval ? "waiting-approval" : policy.mode === "safe-auto" ? "open" : "open",
    severity: finding.severity,
    resource: finding.resource,
    service: manifest.domain,
    summary: finding.summary,
    createdAt,
    updatedAt: createdAt,
    signal: {
      id: createId("signal"),
      findingId: finding.id,
      kind: finding.kind,
      resource: finding.resource,
      severity: finding.severity,
      summary: finding.summary,
      evidence: [...finding.evidence],
      metadata: { ...finding.metadata },
      observedAt: createdAt
    },
    sourceFinding: finding,
    hypothesis: {
      id: createId("hypothesis"),
      summary: `Likely requires ${manifest.domain} remediation via ${playbookId}`,
      confidence: policy.requiresApproval ? "medium" : "high",
      reasoning: `Finding ${finding.kind} matched the ${playbookId} runbook.`
    },
    proposal: {
      playbookId,
      riskTier: manifest.riskTier,
      requiresApproval: policy.requiresApproval,
      blastRadius: manifest.blastRadius,
      whySafe: manifest.whySafe,
      operatorExplanation: manifest.operatorExplanation,
      cooldownMs: policy.cooldownMs
    },
    approvalRequest: policy.requiresApproval
      ? {
          id: createId("approval"),
          status: "pending",
          channel: "feishu",
          requestedAt: createdAt
        }
      : undefined,
    timeline: [createTimelineEvent("incident.created", "Incident created", finding.summary)]
  };

  if (incident.approvalRequest) {
    incident.timeline.push(
      createTimelineEvent(
        "approval.requested",
        "Approval requested",
        `Clawion requires operator approval before running ${playbookId}.`
      )
    );
  }

  return incident;
}

async function notifyIncident(
  incident: Incident,
  store: ClawionStore,
  feishu: FeishuChannel
): Promise<FeishuCardReceipt | null> {
  const config = await store.getFeishuConfig?.();
  const receipt = await feishu.sendIncidentCard(incident, config ?? null);
  if (!receipt) {
    return null;
  }

  incident.timeline.push(
    createTimelineEvent(
      "notification.sent",
      "Feishu card sent",
      `Sent incident card to ${receipt.target}.`
    )
  );
  incident.updatedAt = nowIso();
  return receipt;
}

function applyExecutionOutcome(incident: Incident, execution: ExecutionRecord): Incident {
  const status = execution.decision === "executed" && execution.verificationResult.ok ? "resolved" : "blocked";
  incident.status = status;
  incident.executionRecordId = execution.id;
  incident.actionAttempt = {
    id: createId("action"),
    status: execution.decision === "executed" ? "executed" : "blocked",
    startedAt: execution.timestamp,
    finishedAt: nowIso(),
    executionRecordId: execution.id,
    verificationSummary: execution.verificationResult.summary,
    commandCount: execution.commands.length
  };
  incident.timeline.push(
    createTimelineEvent(
      status === "resolved" ? "action.completed" : "action.blocked",
      status === "resolved" ? "Runbook executed" : "Runbook blocked",
      `${incident.proposal.playbookId}: ${execution.verificationResult.summary}`
    )
  );
  incident.postmortem = buildPostmortem(incident, execution);
  incident.timeline.push(
    createTimelineEvent("postmortem.generated", "Postmortem generated", incident.postmortem.summary)
  );
  incident.updatedAt = nowIso();
  return incident;
}

export async function processFindingIntoIncident(options: {
  shell: ShellAdapter;
  store: ClawionStore;
  feishu: FeishuChannel;
  finding: Finding;
}): Promise<{ incident: Incident; execution?: ExecutionRecord } | null> {
  const incident = buildIncident(options.finding);
  if (!incident) {
    return null;
  }

  await notifyIncident(incident, options.store, options.feishu);

  if (incident.proposal.requiresApproval) {
    await options.store.upsertIncident(incident);
    return { incident };
  }

  const manifest = getPlaybookManifest(incident.proposal.playbookId);
  const execution = await executePlaybookForFinding({
    shell: options.shell,
    history: options.store,
    finding: incident.sourceFinding,
    manifest
  });

  applyExecutionOutcome(incident, execution);
  await options.store.upsertIncident(incident);
  return { incident, execution };
}

export async function approveIncident(options: {
  incidentId: string;
  shell: ShellAdapter;
  store: ClawionStore;
  feishu: FeishuChannel;
  operatorId?: string;
  note?: string;
}): Promise<{ incident: Incident; execution: ExecutionRecord }> {
  const incident = await options.store.getIncident(options.incidentId);
  if (!incident) {
    throw new Error(`Incident not found: ${options.incidentId}`);
  }
  if (!incident.approvalRequest || incident.approvalRequest.status !== "pending") {
    throw new Error(`Incident is not waiting for approval: ${options.incidentId}`);
  }

  incident.approvalRequest.status = "approved";
  incident.approvalRequest.operatorId = options.operatorId;
  incident.approvalRequest.note = options.note;
  incident.approvalRequest.resolvedAt = nowIso();
  incident.timeline.push(
    createTimelineEvent("approval.approved", "Approval granted", options.note ?? "Operator approved the runbook.")
  );

  const manifest = getPlaybookManifest(incident.proposal.playbookId);
  const execution = await executePlaybookForFinding({
    shell: options.shell,
    history: options.store,
    finding: incident.sourceFinding,
    manifest,
    approved: true
  });

  applyExecutionOutcome(incident, execution);
  await options.store.upsertIncident(incident);

  const config = await options.store.getFeishuConfig?.();
  const receipt = await options.feishu.sendIncidentCard(incident, config ?? null);
  if (receipt) {
    await options.feishu.updateIncidentCard(incident, receipt, config ?? null);
  }

  return { incident, execution };
}

export async function rejectIncident(options: {
  incidentId: string;
  store: ClawionStore;
  operatorId?: string;
  note?: string;
}): Promise<Incident> {
  const incident = await options.store.getIncident(options.incidentId);
  if (!incident || !incident.approvalRequest) {
    throw new Error(`Incident is not waiting for approval: ${options.incidentId}`);
  }

  incident.status = "rejected";
  incident.approvalRequest.status = "rejected";
  incident.approvalRequest.operatorId = options.operatorId;
  incident.approvalRequest.note = options.note;
  incident.approvalRequest.resolvedAt = nowIso();
  incident.postmortem = buildPostmortem(incident);
  incident.timeline.push(
    createTimelineEvent("approval.rejected", "Approval rejected", options.note ?? "Operator rejected the proposed action.")
  );
  incident.timeline.push(
    createTimelineEvent("postmortem.generated", "Postmortem generated", incident.postmortem.summary)
  );
  incident.updatedAt = nowIso();
  await options.store.upsertIncident(incident);
  return incident;
}

export async function snoozeIncident(options: {
  incidentId: string;
  store: ClawionStore;
  operatorId?: string;
  minutes?: number;
  note?: string;
}): Promise<Incident> {
  const incident = await options.store.getIncident(options.incidentId);
  if (!incident || !incident.approvalRequest) {
    throw new Error(`Incident is not waiting for approval: ${options.incidentId}`);
  }

  const minutes = options.minutes ?? 30;
  const snoozedUntil = new Date(Date.now() + minutes * 60_000).toISOString();
  incident.status = "snoozed";
  incident.approvalRequest.status = "snoozed";
  incident.approvalRequest.operatorId = options.operatorId;
  incident.approvalRequest.note = options.note;
  incident.approvalRequest.resolvedAt = nowIso();
  incident.approvalRequest.snoozedUntil = snoozedUntil;
  incident.timeline.push(
    createTimelineEvent(
      "approval.snoozed",
      "Incident snoozed",
      options.note ?? `Operator snoozed the incident for ${minutes} minutes.`
    )
  );
  incident.updatedAt = nowIso();
  await options.store.upsertIncident(incident);
  return incident;
}

export function renderIncidentReplay(incident: Incident): string {
  const lines = [
    "# Incident Replay",
    "",
    `- Incident: ${incident.id}`,
    `- Status: ${incident.status}`,
    `- Service: ${incident.service}`,
    `- Resource: ${incident.resource}`,
    `- Summary: ${incident.summary}`,
    `- Playbook: ${incident.proposal.playbookId}`,
    "",
    "## Timeline"
  ];

  for (const event of incident.timeline) {
    lines.push(`- ${event.occurredAt} ${event.title}: ${event.body}`);
  }

  if (incident.postmortem) {
    lines.push("");
    lines.push("## Postmortem");
    lines.push(`- Summary: ${incident.postmortem.summary}`);
    lines.push(`- Root cause: ${incident.postmortem.rootCause}`);
  }

  return lines.join("\n");
}
