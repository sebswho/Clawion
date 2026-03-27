import { createId } from "../domain/ids.ts";
import type {
  ClawionConfig,
  ExecutionRecord,
  Incident,
  IncidentAnalysis,
  LlmCallRecord
} from "../domain/types.ts";

export interface IncidentAnalysisInput {
  incident: Incident;
  recentExecutions: ExecutionRecord[];
}

export interface IncidentAnalysisResult {
  analysis: IncidentAnalysis;
  callRecord?: LlmCallRecord;
}

export interface LlmConnectionTestResult {
  ok: boolean;
  provider: string;
  model: string;
  summary: string;
}

export interface IncidentAnalyzer {
  analyzeIncident(input: IncidentAnalysisInput): Promise<IncidentAnalysisResult>;
  testConnection(): Promise<LlmConnectionTestResult>;
}

interface OpenAiChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function extractContent(payload: OpenAiChatCompletionResponse): string {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((item) => item.text ?? "")
      .join("")
      .trim();
  }
  return "";
}

function parseJsonBlock(content: string): Record<string, unknown> {
  const trimmed = content.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch?.[1] ?? trimmed;
  return JSON.parse(candidate) as Record<string, unknown>;
}

function summarizeExecution(record: ExecutionRecord): string {
  return `${record.playbookId}:${record.decision}:${record.verificationResult.summary}`;
}

function asStringArray(value: unknown, fallback: string[] = []): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : fallback;
}

function sanitizeText(value: unknown, fallback: string, maxLength: number): string {
  const normalized = String(value ?? fallback)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (normalized || fallback).slice(0, maxLength);
}

function containsDangerousOperationalContent(value: string): boolean {
  const normalized = value.toLowerCase();
  return [
    /rm\s+-rf\b/,
    /curl\s+https?:\/\/\S+\s*\|\s*(bash|sh)\b/,
    /wget\s+\S+\s*\|\s*(bash|sh)\b/,
    /\bsudo\b/,
    /\bmkfs\b/,
    /\bdd\s+if=/,
    /\bchmod\s+777\b/,
    /\$\(/,
    /`[^`]+`/
  ].some((pattern) => pattern.test(normalized));
}

function validateAnalysisSafety(analysis: IncidentAnalysis): void {
  const candidateTexts = [
    analysis.summary,
    analysis.diagnosis,
    analysis.operatorBrief,
    analysis.whySafe,
    ...analysis.suggestedActions,
    ...analysis.nextSteps
  ];

  if (candidateTexts.some(containsDangerousOperationalContent)) {
    throw new Error("LLM analysis contained unsafe operational guidance");
  }
}

export function createFallbackIncidentAnalysis(
  incident: Incident,
  reason?: string,
  meta?: { provider?: string; model?: string }
): IncidentAnalysis {
  const baseSuggestion = incident.proposal.requiresApproval
    ? "Review the proposed runbook in Feishu and approve it if the blast radius looks acceptable."
    : "Run the recommended low-risk playbook and verify the affected resource recovers.";

  return {
    summary: `Clawion detected ${incident.summary.toLowerCase()} and generated a deterministic operator brief.`,
    diagnosis: `The signal ${incident.signal.kind} matched ${incident.proposal.playbookId}. ${reason ?? "The LLM layer was unavailable, so Clawion fell back to built-in reasoning."}`,
    operatorBrief: `${baseSuggestion} If verification fails, inspect the replay trail before retrying.`,
    confidence: incident.proposal.requiresApproval ? "medium" : "high",
    suggestedActions: [baseSuggestion],
    nextSteps: incident.proposal.requiresApproval
      ? ["Wait for operator approval in Feishu", "Use the replay trail if the action is rejected"]
      : ["Watch verification output", "Escalate manually if the service does not recover"],
    whySafe: incident.proposal.whySafe,
    degraded: true,
    source: "fallback",
    provider: meta?.provider,
    model: meta?.model,
    generatedAt: new Date().toISOString()
  };
}

export class OpenAiCompatibleIncidentAnalyzer implements IncidentAnalyzer {
  constructor(
    private readonly config: ClawionConfig["llm"],
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  async testConnection(): Promise<LlmConnectionTestResult> {
    const response = await this.fetchFn(`${trimTrailingSlash(this.config.baseUrl)}/models`, {
      method: "GET",
      headers: this.headers()
    });

    if (!response.ok) {
      return {
        ok: false,
        provider: this.config.provider,
        model: this.config.model,
        summary: `Model endpoint returned HTTP ${response.status}`
      };
    }

    return {
      ok: true,
      provider: this.config.provider,
      model: this.config.model,
      summary: "OpenAI-compatible endpoint responded successfully"
    };
  }

  async analyzeIncident(input: IncidentAnalysisInput): Promise<IncidentAnalysisResult> {
    const startedAt = new Date().toISOString();
    const prompt = this.buildPrompt(input);
    const response = await this.fetchFn(`${trimTrailingSlash(this.config.baseUrl)}/chat/completions`, {
      method: "POST",
      headers: {
        ...this.headers(),
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: this.config.model,
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content:
              "You are an SRE assistant for Clawion. Return strict JSON with keys summary, diagnosis, operatorBrief, confidence, suggestedActions, nextSteps, whySafe."
          },
          {
            role: "user",
            content: prompt
          }
        ]
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs)
    });

    if (!response.ok) {
      throw new Error(`LLM request failed with HTTP ${response.status}`);
    }

    const payload = (await response.json()) as OpenAiChatCompletionResponse;
    const content = extractContent(payload);
    if (!content.trim()) {
      throw new Error("LLM returned an empty analysis");
    }

    let analysis: IncidentAnalysis;
    let callOk = true;
    let callError: string | undefined;

    try {
      const parsed = parseJsonBlock(content);
      analysis = {
        summary: sanitizeText(parsed.summary, input.incident.summary, 240),
        diagnosis: sanitizeText(parsed.diagnosis, input.incident.hypothesis.reasoning, 1_200),
        operatorBrief: sanitizeText(parsed.operatorBrief, input.incident.proposal.operatorExplanation, 1_200),
        confidence: (parsed.confidence === "low" || parsed.confidence === "medium" || parsed.confidence === "high"
          ? parsed.confidence
          : "medium") as IncidentAnalysis["confidence"],
        suggestedActions: asStringArray(parsed.suggestedActions, [input.incident.proposal.operatorExplanation])
          .map((item) => sanitizeText(item, input.incident.proposal.operatorExplanation, 240))
          .slice(0, 5),
        nextSteps: asStringArray(parsed.nextSteps, ["Review the incident replay trail if the service does not recover."])
          .map((item) => sanitizeText(item, "Review the incident replay trail if the service does not recover.", 240))
          .slice(0, 5),
        whySafe: sanitizeText(parsed.whySafe, input.incident.proposal.whySafe, 1_200),
        degraded: false,
        source: "llm",
        provider: this.config.provider,
        model: this.config.model,
        generatedAt: startedAt
      };
      validateAnalysisSafety(analysis);
    } catch (error) {
      callOk = false;
      callError = error instanceof Error ? error.message : String(error);
      analysis = createFallbackIncidentAnalysis(input.incident, callError, {
        provider: this.config.provider,
        model: this.config.model
      });
    }

    return {
      analysis,
      callRecord: {
        id: createId("llm"),
        timestamp: startedAt,
        provider: this.config.provider,
        model: this.config.model,
        purpose: "incident-analysis",
        inputSummary: `${input.incident.signal.kind} ${input.incident.resource}`,
        outputSummary: analysis.summary,
        inputTokens: payload.usage?.prompt_tokens,
        outputTokens: payload.usage?.completion_tokens,
        ok: callOk,
        error: callError
      }
    };
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.config.apiKey) {
      headers.authorization = `Bearer ${this.config.apiKey}`;
    }
    return headers;
  }

  private buildPrompt(input: IncidentAnalysisInput): string {
    const recentExecutions = input.recentExecutions.slice(-3).map(summarizeExecution).join("\n- ");
    return [
      `Incident summary: ${input.incident.summary}`,
      `Severity: ${input.incident.severity}`,
      `Resource: ${input.incident.resource}`,
      `Signal kind: ${input.incident.signal.kind}`,
      `Evidence: ${input.incident.signal.evidence.join(", ")}`,
      `Suggested playbook: ${input.incident.proposal.playbookId}`,
      `Blast radius: ${input.incident.proposal.blastRadius}`,
      recentExecutions ? `Recent executions:\n- ${recentExecutions}` : "Recent executions: none",
      "Keep the reasoning operationally safe and avoid suggesting privileged actions outside the proposed playbook."
    ].join("\n");
  }
}
