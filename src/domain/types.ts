export type Severity = "low" | "medium" | "high" | "critical";
export type RiskTier = "low" | "medium" | "high" | "critical";
export type ExecutionMode = "observe" | "safe-auto" | "approval-required" | "blocked";
export type ExecutionDecision = "executed" | "blocked" | "pending-approval";
export type RestoreScope = "memory" | "project";
export type IncidentStatus = "open" | "waiting-approval" | "resolved" | "blocked" | "rejected" | "snoozed";
export type ApprovalDecisionStatus = "pending" | "approved" | "rejected" | "snoozed";
export type HypothesisConfidence = "low" | "medium" | "high";
export type DecisionSource = "auto-policy" | "operator" | "manual-cli" | "system";
export type LlmPurpose = "incident-analysis" | "postmortem-summary" | "connectivity-test";
export type TimelineEventKind =
  | "incident.created"
  | "analysis.generated"
  | "notification.sent"
  | "approval.requested"
  | "approval.approved"
  | "approval.rejected"
  | "approval.snoozed"
  | "action.started"
  | "action.completed"
  | "action.blocked"
  | "postmortem.generated";

export interface Finding {
  id: string;
  kind: string;
  resource: string;
  severity: Severity;
  summary: string;
  evidence: string[];
  recommendedPlaybooks: string[];
  metadata: Record<string, string | number | boolean | undefined>;
}

export interface PlaybookCommand {
  command: string;
  description: string;
}

export type PlaybookVariableKind = "shell-token" | "url";

export interface PlaybookVariableSchema {
  kind: PlaybookVariableKind;
  maxLength?: number;
}

export interface PlaybookApproval {
  required: boolean;
  confirmationText?: string;
}

export interface PlaybookManifest {
  id: string;
  domain: string;
  riskTier: RiskTier;
  supportedOs: string[];
  summary: string;
  blastRadius: string;
  whySafe: string;
  operatorExplanation: string;
  allowedCommands: string[];
  allowedPaths: string[];
  variables: Record<string, PlaybookVariableSchema>;
  prechecks: PlaybookCommand[];
  steps: PlaybookCommand[];
  verify: PlaybookCommand[];
  rollback: PlaybookCommand[];
  approvals: PlaybookApproval;
}

export interface ExecutionPolicy {
  mode: ExecutionMode;
  allowedCommands: string[];
  allowedPaths: string[];
  timeoutMs: number;
  requiresApproval: boolean;
  cooldownMs: number;
}

export interface ExecutedCommand {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  phase: "precheck" | "step" | "verify" | "rollback";
}

export interface VerificationResult {
  ok: boolean;
  summary: string;
}

export interface RollbackResult {
  attempted: boolean;
  ok: boolean;
  summary: string;
}

export interface ExecutionRecord {
  id: string;
  timestamp: string;
  findingId: string;
  playbookId: string;
  finding: Finding;
  decision: ExecutionDecision;
  commands: ExecutedCommand[];
  artifacts: string[];
  verificationResult: VerificationResult;
  rollbackResult: RollbackResult;
  requiresApproval: boolean;
}

export interface HistoryStore {
  append(record: ExecutionRecord): Promise<void>;
  list(): Promise<ExecutionRecord[]>;
  appendLlmCall?(record: LlmCallRecord): Promise<void>;
  listLlmCalls?(): Promise<LlmCallRecord[]>;
}

export interface Signal {
  id: string;
  findingId: string;
  kind: string;
  resource: string;
  severity: Severity;
  summary: string;
  evidence: string[];
  metadata: Record<string, string | number | boolean | undefined>;
  observedAt: string;
}

export interface Hypothesis {
  id: string;
  summary: string;
  confidence: HypothesisConfidence;
  reasoning: string;
}

export interface RunbookProposal {
  playbookId: string;
  riskTier: RiskTier;
  requiresApproval: boolean;
  blastRadius: string;
  whySafe: string;
  operatorExplanation: string;
  cooldownMs: number;
}

export interface ApprovalRequest {
  id: string;
  status: ApprovalDecisionStatus;
  channel: "feishu";
  target?: string;
  requestedAt: string;
  resolvedAt?: string;
  operatorId?: string;
  note?: string;
  snoozedUntil?: string;
}

export interface ActionAttempt {
  id: string;
  status: "pending" | "executed" | "blocked";
  startedAt: string;
  finishedAt?: string;
  executionRecordId?: string;
  verificationSummary: string;
  commandCount: number;
}

export interface TimelineEvent {
  id: string;
  kind: TimelineEventKind;
  occurredAt: string;
  title: string;
  body: string;
  metadata: Record<string, string | number | boolean | undefined>;
}

export interface Postmortem {
  generatedAt: string;
  summary: string;
  rootCause: string;
  impact: string;
  actionsTaken: string[];
  followUps: string[];
}

export interface IncidentAnalysis {
  summary: string;
  diagnosis: string;
  operatorBrief: string;
  confidence: HypothesisConfidence;
  suggestedActions: string[];
  nextSteps: string[];
  whySafe: string;
  degraded: boolean;
  source: "llm" | "fallback";
  provider?: string;
  model?: string;
  generatedAt: string;
}

export interface NotificationReceipt {
  channel: "feishu";
  messageId: string;
  target: string;
  updatedAt?: string;
}

export interface ResolutionSummary {
  generatedAt: string;
  outcome: IncidentStatus;
  summary: string;
  nextSteps: string[];
}

export interface Incident {
  id: string;
  fingerprint: string;
  status: IncidentStatus;
  severity: Severity;
  resource: string;
  service: string;
  summary: string;
  createdAt: string;
  updatedAt: string;
  signal: Signal;
  sourceFinding: Finding;
  hypothesis: Hypothesis;
  proposal: RunbookProposal;
  analysis: IncidentAnalysis;
  approvalRequest?: ApprovalRequest;
  actionAttempt?: ActionAttempt;
  executionRecordId?: string;
  notificationReceipt?: NotificationReceipt;
  decisionSource?: DecisionSource;
  resolutionSummary?: ResolutionSummary;
  postmortem?: Postmortem;
  timeline: TimelineEvent[];
}

export interface FeishuConfig {
  appId: string;
  appSecret: string;
  domain: "feishu" | "lark";
  tenantMode: "china" | "global";
  defaultChatTarget: string;
  approvalOperators: string[];
  quietHours?: {
    start: string;
    end: string;
  };
  severityThreshold: Severity;
  dedupeWindowMs: number;
  callbackToken?: string;
  encryptKey?: string;
}

export interface IncidentStore {
  upsertIncident(incident: Incident): Promise<void>;
  getIncident(id: string): Promise<Incident | null>;
  listIncidents(): Promise<Incident[]>;
  clearIncidents?(): Promise<void>;
  saveFeishuConfig?(config: FeishuConfig): Promise<void>;
  getFeishuConfig?(): Promise<FeishuConfig | null>;
}

export type ClawionStore = HistoryStore & IncidentStore;

export interface LlmCallRecord {
  id: string;
  timestamp: string;
  provider: string;
  model: string;
  purpose: LlmPurpose;
  inputSummary: string;
  outputSummary: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  ok: boolean;
  error?: string;
}

export interface ClawionConfig {
  version: 1;
  llm: {
    provider: string;
    baseUrl: string;
    apiKey?: string;
    model: string;
    timeoutMs: number;
  };
  feishu: FeishuConfig;
  daemon: {
    heartbeatIntervalMs: number;
    dedupeWindowMs: number;
    logLevel: "debug" | "info" | "warn" | "error";
  };
  host: {
    supportedOs: string[];
    runtime: "bun";
  };
  callbacks: {
    publicBaseUrl?: string;
    feishuWebhookPath: string;
  };
  api: {
    bindHost: string;
    bearerToken?: string;
    actionRateLimitWindowMs: number;
    actionRateLimitMax: number;
    webhookRateLimitWindowMs: number;
    webhookRateLimitMax: number;
  };
  storage: {
    configPath: string;
    sqlitePath: string;
    logPath: string;
  };
}

export interface DoctorCheck {
  id: string;
  ok: boolean;
  summary: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}
