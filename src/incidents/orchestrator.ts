import { createId } from "../domain/ids.ts";
import type {
  ClawionStore,
  DecisionSource,
  ExecutionRecord,
  Finding,
  Incident,
  Postmortem,
  ResolutionSummary,
  TimelineEvent,
  TimelineEventKind
} from "../domain/types.ts";
import { executePlaybookForFinding } from "../executor/execute-playbook.ts";
import { createFallbackIncidentAnalysis, type IncidentAnalyzer } from "../llm/analyzer.ts";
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

function buildResolutionSummary(incident: Incident): ResolutionSummary {
  const nextSteps =
    incident.status === "blocked"
      ? ["Inspect verification evidence and logs before retrying."]
      : incident.status === "rejected"
        ? ["Review the proposed playbook manually before attempting a retry."]
        : incident.status === "snoozed"
          ? ["Re-evaluate the incident when the snooze window expires."]
          : ["Keep the service under observation."];

  return {
    generatedAt: nowIso(),
    outcome: incident.status,
    summary: `${incident.summary} is now ${incident.status}.`,
    nextSteps
  };
}

function buildPostmortem(incident: Incident, execution?: ExecutionRecord): Postmortem {
  return {
    generatedAt: nowIso(),
    summary: `${incident.summary} on ${incident.resource}`,
    rootCause: incident.analysis.diagnosis,
    impact: incident.proposal.blastRadius,
    actionsTaken: execution
      ? [`Executed ${incident.proposal.playbookId}`, execution.verificationResult.summary]
      : [`No action executed for incident status ${incident.status}`],
    followUps: buildResolutionSummary(incident).nextSteps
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
  const status = policy.requiresApproval ? "waiting-approval" : "open";

  return {
    id: createId("incident"),
    fingerprint: `${finding.kind}:${finding.resource}:${playbookId}`,
    status,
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
    analysis: {
      summary: `Clawion is preparing an incident analysis for ${finding.summary.toLowerCase()}.`,
      diagnosis: `The signal ${finding.kind} matched the ${playbookId} runbook.`,
      operatorBrief: manifest.operatorExplanation,
      confidence: policy.requiresApproval ? "medium" : "high",
      suggestedActions: [manifest.operatorExplanation],
      nextSteps: policy.requiresApproval
        ? ["Wait for operator approval in Feishu before running the playbook."]
        : ["Run the low-risk playbook and verify the service recovers."],
      whySafe: manifest.whySafe,
      degraded: true,
      source: "fallback",
      generatedAt: createdAt
    },
    approvalRequest: policy.requiresApproval
      ? {
          id: createId("approval"),
          status: "pending",
          channel: "feishu",
          requestedAt: createdAt
        }
      : undefined,
    decisionSource: policy.requiresApproval ? "operator" : "auto-policy",
    timeline: [createTimelineEvent("incident.created", "Incident created", finding.summary)]
  };
}

async function analyzeIncident(
  incident: Incident,
  store: ClawionStore,
  analyzer?: IncidentAnalyzer
): Promise<void> {
  const recentExecutions = await store.list();
  try {
    if (!analyzer) {
      incident.analysis = createFallbackIncidentAnalysis(incident);
    } else {
      const result = await analyzer.analyzeIncident({
        incident,
        recentExecutions
      });
      incident.analysis = result.analysis;
      if (result.callRecord) {
        await store.appendLlmCall?.(result.callRecord);
      }
    }
  } catch (error) {
    incident.analysis = createFallbackIncidentAnalysis(
      incident,
      error instanceof Error ? error.message : String(error)
    );
  }

  incident.timeline.push(
    createTimelineEvent("analysis.generated", "Analysis generated", incident.analysis.summary)
  );
  incident.updatedAt = nowIso();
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

  incident.notificationReceipt = {
    channel: "feishu",
    messageId: receipt.messageId,
    target: receipt.target,
    updatedAt: nowIso()
  };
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

async function refreshFeishuCard(incident: Incident, store: ClawionStore, feishu: FeishuChannel): Promise<void> {
  if (!incident.notificationReceipt) {
    return;
  }

  const config = await store.getFeishuConfig?.();
  const receipt: FeishuCardReceipt = {
    ...incident.notificationReceipt,
    card: {}
  };
  await feishu.updateIncidentCard(incident, receipt, config ?? null);
  incident.notificationReceipt.updatedAt = nowIso();
}

function applyExecutionOutcome(
  incident: Incident,
  execution: ExecutionRecord,
  decisionSource: DecisionSource
): Incident {
  const status = execution.decision === "executed" && execution.verificationResult.ok ? "resolved" : "blocked";
  incident.status = status;
  incident.decisionSource = decisionSource;
  incident.executionRecordId = execution.id;
  incident.timeline.push(
    createTimelineEvent("action.started", "Runbook started", `Running ${incident.proposal.playbookId}.`)
  );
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
  incident.resolutionSummary = buildResolutionSummary(incident);
  incident.postmortem = buildPostmortem(incident, execution);
  incident.timeline.push(
    createTimelineEvent("postmortem.generated", "Postmortem generated", incident.postmortem.summary)
  );
  incident.updatedAt = nowIso();
  return incident;
}

async function finishIncidentMutation(incident: Incident, store: ClawionStore, feishu: FeishuChannel): Promise<void> {
  await store.upsertIncident(incident);
  await refreshFeishuCard(incident, store, feishu);
}

export async function processFindingIntoIncident(options: {
  shell: ShellAdapter;
  store: ClawionStore;
  feishu: FeishuChannel;
  finding: Finding;
  llm?: IncidentAnalyzer;
}): Promise<{ incident: Incident; execution?: ExecutionRecord } | null> {
  const incident = buildIncident(options.finding);
  if (!incident) {
    return null;
  }

  await analyzeIncident(incident, options.store, options.llm);
  await notifyIncident(incident, options.store, options.feishu);

  if (incident.proposal.requiresApproval) {
    await finishIncidentMutation(incident, options.store, options.feishu);
    return { incident };
  }

  const manifest = getPlaybookManifest(incident.proposal.playbookId);
  const execution = await executePlaybookForFinding({
    shell: options.shell,
    history: options.store,
    finding: incident.sourceFinding,
    manifest
  });

  applyExecutionOutcome(incident, execution, "auto-policy");
  await finishIncidentMutation(incident, options.store, options.feishu);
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
  incident.decisionSource = "operator";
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

  applyExecutionOutcome(incident, execution, "operator");
  await finishIncidentMutation(incident, options.store, options.feishu);

  return { incident, execution };
}

export async function rejectIncident(options: {
  incidentId: string;
  store: ClawionStore;
  feishu?: FeishuChannel;
  operatorId?: string;
  note?: string;
}): Promise<Incident> {
  const incident = await options.store.getIncident(options.incidentId);
  if (!incident || !incident.approvalRequest) {
    throw new Error(`Incident is not waiting for approval: ${options.incidentId}`);
  }

  incident.status = "rejected";
  incident.decisionSource = "operator";
  incident.approvalRequest.status = "rejected";
  incident.approvalRequest.operatorId = options.operatorId;
  incident.approvalRequest.note = options.note;
  incident.approvalRequest.resolvedAt = nowIso();
  incident.resolutionSummary = buildResolutionSummary(incident);
  incident.postmortem = buildPostmortem(incident);
  incident.timeline.push(
    createTimelineEvent("approval.rejected", "Approval rejected", options.note ?? "Operator rejected the proposed action.")
  );
  incident.timeline.push(
    createTimelineEvent("postmortem.generated", "Postmortem generated", incident.postmortem.summary)
  );
  incident.updatedAt = nowIso();
  await options.store.upsertIncident(incident);
  if (options.feishu) {
    await refreshFeishuCard(incident, options.store, options.feishu);
  }
  return incident;
}

export async function snoozeIncident(options: {
  incidentId: string;
  store: ClawionStore;
  feishu?: FeishuChannel;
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
  incident.decisionSource = "operator";
  incident.approvalRequest.status = "snoozed";
  incident.approvalRequest.operatorId = options.operatorId;
  incident.approvalRequest.note = options.note;
  incident.approvalRequest.resolvedAt = nowIso();
  incident.approvalRequest.snoozedUntil = snoozedUntil;
  incident.resolutionSummary = buildResolutionSummary(incident);
  incident.timeline.push(
    createTimelineEvent(
      "approval.snoozed",
      "Incident snoozed",
      options.note ?? `Operator snoozed the incident for ${minutes} minutes.`
    )
  );
  incident.updatedAt = nowIso();
  await options.store.upsertIncident(incident);
  if (options.feishu) {
    await refreshFeishuCard(incident, options.store, options.feishu);
  }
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
    `- Analysis: ${incident.analysis.summary}`,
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
