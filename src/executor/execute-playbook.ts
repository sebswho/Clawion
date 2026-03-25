import { createId } from "../domain/ids.ts";
import type {
  ExecutedCommand,
  ExecutionDecision,
  ExecutionRecord,
  Finding,
  HistoryStore,
  PlaybookCommand,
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

function renderCommand(command: string, finding: Finding): string {
  return command.replaceAll(/\{\{(\w+)\}\}/g, (_, key) => {
    const value = finding.metadata[key];
    if (value === undefined || value === null) {
      throw new Error(`Missing playbook variable: ${key}`);
    }
    return String(value);
  });
}

function commandBase(command: string): string {
  return command.trim().split(/\s+/)[0] ?? "";
}

async function runPhase(
  shell: ShellAdapter,
  phase: ExecutedCommand["phase"],
  finding: Finding,
  items: PlaybookCommand[],
  allowedCommands: string[]
): Promise<{ ok: boolean; commands: ExecutedCommand[] }> {
  const commands: ExecutedCommand[] = [];
  for (const item of items) {
    const command = renderCommand(item.command, finding);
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
