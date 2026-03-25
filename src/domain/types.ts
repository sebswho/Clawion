export type Severity = "low" | "medium" | "high" | "critical";
export type RiskTier = "low" | "medium" | "high" | "critical";
export type ExecutionMode = "observe" | "safe-auto" | "approval-required" | "blocked";
export type ExecutionDecision = "executed" | "blocked" | "pending-approval";
export type RestoreScope = "memory" | "project";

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
  allowedCommands: string[];
  allowedPaths: string[];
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
