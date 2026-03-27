import { createId } from "../domain/ids.ts";
import type {
  ExecutedCommand,
  ExecutionDecision,
  ExecutionRecord,
  Finding,
  HistoryStore,
  PlaybookCommand,
  PlaybookVariableSchema,
  PlaybookManifest,
  VerificationResult
} from "../domain/types.ts";
import { decideExecutionPolicy } from "../policy/engine.ts";
import type { ShellAdapter } from "../system/shell.ts";

interface ExecuteOptions {
  shell: ShellAdapter;
  history: HistoryStore;
  finding: Finding;
  manifest: PlaybookManifest;
  approved?: boolean;
}

function extractTemplateVariables(command: string): string[] {
  return [...command.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1] ?? "").filter(Boolean);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function normalizeShellToken(value: unknown, key: string, schema: PlaybookVariableSchema): string {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    throw new Error(`Invalid playbook variable "${key}": empty value`);
  }
  if (schema.maxLength && normalized.length > schema.maxLength) {
    throw new Error(`Invalid playbook variable "${key}": value exceeds ${schema.maxLength} characters`);
  }
  if (!/^[A-Za-z0-9._:@/-]+$/.test(normalized)) {
    throw new Error(`Invalid playbook variable "${key}": unsupported characters`);
  }
  return normalized;
}

function normalizeUrl(value: unknown, key: string, schema: PlaybookVariableSchema): string {
  const raw = String(value ?? "").trim();
  if (!raw) {
    throw new Error(`Invalid playbook variable "${key}": empty value`);
  }
  if (schema.maxLength && raw.length > schema.maxLength) {
    throw new Error(`Invalid playbook variable "${key}": value exceeds ${schema.maxLength} characters`);
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid playbook variable "${key}": expected a valid URL`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Invalid playbook variable "${key}": only http/https URLs are allowed`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Invalid playbook variable "${key}": credentials are not allowed`);
  }
  if (/[\u0000-\u001F\u007F]/.test(raw)) {
    throw new Error(`Invalid playbook variable "${key}": control characters are not allowed`);
  }

  return parsed.toString();
}

function normalizeTemplateValue(key: string, value: unknown, schema: PlaybookVariableSchema): string {
  if (value === undefined || value === null) {
    throw new Error(`Missing playbook variable: ${key}`);
  }

  switch (schema.kind) {
    case "shell-token":
      return normalizeShellToken(value, key, schema);
    case "url":
      return normalizeUrl(value, key, schema);
    default:
      throw new Error(`Invalid playbook variable "${key}": unsupported schema kind`);
  }
}

function renderCommand(command: string, finding: Finding, manifest: PlaybookManifest): string {
  const variables = extractTemplateVariables(command);
  for (const key of variables) {
    if (!manifest.variables[key]) {
      throw new Error(`Invalid playbook variable "${key}": variable is not declared in the playbook manifest`);
    }
  }

  return command.replaceAll(/\{\{(\w+)\}\}/g, (_, key) => {
    const schema = manifest.variables[key];
    if (!schema) {
      throw new Error(`Invalid playbook variable "${key}": variable is not declared in the playbook manifest`);
    }
    const normalized = normalizeTemplateValue(key, finding.metadata[key], schema);
    return shellQuote(normalized);
  });
}

function commandBase(command: string): string {
  return command.trim().split(/\s+/)[0] ?? "";
}

async function runPhase(
  shell: ShellAdapter,
  phase: ExecutedCommand["phase"],
  finding: Finding,
  manifest: PlaybookManifest,
  items: PlaybookCommand[],
  allowedCommands: string[]
): Promise<{ ok: boolean; commands: ExecutedCommand[] }> {
  const commands: ExecutedCommand[] = [];
  for (const item of items) {
    let command: string;
    try {
      command = renderCommand(item.command, finding, manifest);
    } catch (error) {
      commands.push({
        command: item.command,
        exitCode: 126,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        phase
      });
      return { ok: false, commands };
    }

    if (!allowedCommands.includes(commandBase(command))) {
      commands.push({
        command,
        exitCode: 126,
        stdout: "",
        stderr: `Command is not allowlisted: ${commandBase(command)}`,
        phase
      });
      return { ok: false, commands };
    }

    const result = await shell.exec(command);
    commands.push({
      command,
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      phase
    });

    if (result.exitCode !== 0) {
      return { ok: false, commands };
    }
  }

  return { ok: true, commands };
}

function verificationFrom(commands: ExecutedCommand[]): VerificationResult {
  if (commands.length === 0) {
    return { ok: true, summary: "No verification commands defined" };
  }

  const failed = commands.find((command) => command.exitCode !== 0);
  if (failed) {
    return {
      ok: false,
      summary: `Verification failed during "${failed.command}"`
    };
  }

  const healthResult = commands.find((command) => command.command.startsWith("docker inspect"));
  if (healthResult && !healthResult.stdout.includes("healthy")) {
    return {
      ok: false,
      summary: "Container health did not recover to healthy"
    };
  }

  return { ok: true, summary: "Verification passed" };
}

export async function executePlaybookForFinding(options: ExecuteOptions): Promise<ExecutionRecord> {
  const policy = decideExecutionPolicy(options.finding, options.manifest);
  const record: ExecutionRecord = {
    id: createId("job"),
    timestamp: new Date().toISOString(),
    findingId: options.finding.id,
    playbookId: options.manifest.id,
    finding: options.finding,
    decision: "blocked",
    commands: [],
    artifacts: [],
    verificationResult: { ok: false, summary: "Execution did not start" },
    rollbackResult: { attempted: false, ok: true, summary: "Rollback not needed" },
    requiresApproval: policy.requiresApproval
  };

  if (policy.requiresApproval && !options.approved) {
    record.decision = "pending-approval";
    record.verificationResult = { ok: false, summary: "Waiting for operator approval" };
    await options.history.append(record);
    return record;
  }

  const prechecks = await runPhase(
    options.shell,
    "precheck",
    options.finding,
    options.manifest,
    options.manifest.prechecks,
    policy.allowedCommands
  );
  record.commands.push(...prechecks.commands);
  if (!prechecks.ok) {
    record.decision = "blocked";
    record.verificationResult = { ok: false, summary: "Precheck failed" };
    await options.history.append(record);
    return record;
  }

  const steps = await runPhase(
    options.shell,
    "step",
    options.finding,
    options.manifest,
    options.manifest.steps,
    policy.allowedCommands
  );
  record.commands.push(...steps.commands);
  if (!steps.ok) {
    record.decision = "blocked";
    record.verificationResult = { ok: false, summary: "Execution step failed" };
    await options.history.append(record);
    return record;
  }

  const verify = await runPhase(
    options.shell,
    "verify",
    options.finding,
    options.manifest,
    options.manifest.verify,
    policy.allowedCommands
  );
  record.commands.push(...verify.commands);
  record.verificationResult = verificationFrom(verify.commands);
  record.decision = record.verificationResult.ok ? "executed" : "blocked";

  await options.history.append(record);
  return record;
}

export async function approvePendingExecution(
  jobId: string,
  shell: ShellAdapter,
  history: HistoryStore,
  manifestResolver: (playbookId: string) => PlaybookManifest
): Promise<ExecutionRecord> {
  const records = await history.list();
  const pending = [...records].reverse().find((record) => record.id === jobId && record.decision === "pending-approval");
  if (!pending) {
    throw new Error(`Pending job not found: ${jobId}`);
  }

  return executePlaybookForFinding({
    shell,
    history,
    finding: pending.finding,
    manifest: manifestResolver(pending.playbookId),
    approved: true
  });
}
