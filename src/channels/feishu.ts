import { createHash } from "node:crypto";
import type {
  FeishuConfig,
  Incident,
  IncidentAnalysis,
  NotificationReceipt
} from "../domain/types.ts";

export interface FeishuCardReceipt extends NotificationReceipt {
  card: Record<string, unknown>;
}

export interface FeishuCardActionPayload {
  action: "approve" | "reject" | "snooze";
  incidentId: string;
  operatorId?: string;
}

export interface FeishuOperatorIdentity {
  operatorId: string;
  displayName: string;
}

export interface FeishuChannel {
  sendIncidentCard(incident: Incident, config: FeishuConfig | null): Promise<FeishuCardReceipt | null>;
  updateIncidentCard(incident: Incident, receipt: FeishuCardReceipt, config: FeishuConfig | null): Promise<void>;
  sendThreadReply(
    incident: Incident,
    receipt: FeishuCardReceipt,
    message: string,
    config: FeishuConfig | null
  ): Promise<void>;
  handleCardAction(payload: FeishuCardActionPayload): Promise<FeishuCardActionPayload>;
  resolveOperatorIdentity(openId: string, config?: FeishuConfig | null): Promise<FeishuOperatorIdentity | null>;
  normalizeConversationTarget(target: string): string;
}

interface ParsedTarget {
  receiveIdType: string;
  receiveId: string;
}

interface FeishuMessageResponse {
  code?: number;
  msg?: string;
  data?: {
    message_id?: string;
  };
}

export function normalizeConversationTarget(target: string): string {
  return target.replace(/^(feishu|lark):/i, "");
}

function severityTemplate(severity: Incident["severity"]): string {
  switch (severity) {
    case "critical":
      return "red";
    case "high":
      return "orange";
    case "medium":
      return "yellow";
    default:
      return "blue";
  }
}

function renderAnalysisBlock(analysis: IncidentAnalysis): string {
  return [
    `**Analysis**\n${analysis.summary}`,
    `**Diagnosis**\n${analysis.diagnosis}`,
    `**Operator Brief**\n${analysis.operatorBrief}`,
    analysis.suggestedActions.length > 0
      ? `**Suggested Actions**\n${analysis.suggestedActions.map((item) => `- ${item}`).join("\n")}`
      : "",
    analysis.nextSteps.length > 0
      ? `**Next Steps**\n${analysis.nextSteps.map((item) => `- ${item}`).join("\n")}`
      : ""
  ]
    .filter(Boolean)
    .join("\n\n");
}

function buildActionButton(action: FeishuCardActionPayload["action"], label: string, type: "default" | "primary" | "danger") {
  return {
    tag: "button",
    type,
    text: {
      tag: "plain_text",
      content: label
    },
    value: {
      action
    }
  };
}

export function renderIncidentCard(incident: Incident): Record<string, unknown> {
  return {
    type: "incident-card",
    header: {
      title: `${incident.severity.toUpperCase()} · ${incident.summary}`,
      subtitle: incident.resource
    },
    body: {
      service: incident.service,
      status: incident.status,
      blastRadius: incident.proposal.blastRadius,
      whySafe: incident.analysis.whySafe,
      operatorExplanation: incident.analysis.operatorBrief,
      evidence: incident.signal.evidence,
      playbookId: incident.proposal.playbookId,
      analysis: incident.analysis.summary
    },
    actions: incident.approvalRequest?.status === "pending" ? ["approve", "reject", "snooze"] : []
  };
}

export function buildFeishuInteractiveCard(incident: Incident): Record<string, unknown> {
  const elements: Array<Record<string, unknown>> = [
    {
      tag: "markdown",
      content: [
        `**Service**: ${incident.service}`,
        `**Status**: ${incident.status}`,
        `**Resource**: ${incident.resource}`,
        `**Playbook**: ${incident.proposal.playbookId}`
      ].join("\n")
    },
    {
      tag: "markdown",
      content: `**Blast Radius**\n${incident.proposal.blastRadius}\n\n**Why Safe**\n${incident.analysis.whySafe}`
    },
    {
      tag: "markdown",
      content: renderAnalysisBlock(incident.analysis)
    },
    {
      tag: "markdown",
      content: `**Evidence**\n${incident.signal.evidence.map((item) => `- ${item}`).join("\n")}`
    }
  ];

  if (incident.approvalRequest?.status === "pending") {
    elements.push({
      tag: "action",
      actions: [
        {
          ...buildActionButton("approve", "Approve", "primary"),
          value: { action: "approve", incidentId: incident.id }
        },
        {
          ...buildActionButton("reject", "Reject", "danger"),
          value: { action: "reject", incidentId: incident.id }
        },
        {
          ...buildActionButton("snooze", "Snooze", "default"),
          value: { action: "snooze", incidentId: incident.id }
        }
      ]
    });
  }

  return {
    config: {
      wide_screen_mode: true,
      enable_forward: true
    },
    header: {
      template: severityTemplate(incident.severity),
      title: {
        tag: "plain_text",
        content: `${incident.summary}`
      }
    },
    elements
  };
}

function parseTarget(target: string): ParsedTarget {
  const normalized = normalizeConversationTarget(target);
  const match = normalized.match(/^(chat_id|open_id|user_id|email):(.+)$/);
  if (match) {
    return {
      receiveIdType: match[1] ?? "chat_id",
      receiveId: match[2] ?? normalized
    };
  }

  return {
    receiveIdType: "chat_id",
    receiveId: normalized
  };
}

function baseUrlFor(config: FeishuConfig): string {
  return config.domain === "lark" || config.tenantMode === "global"
    ? "https://open.larksuite.com"
    : "https://open.feishu.cn";
}

function parseMessageId(payload: FeishuMessageResponse): string {
  const messageId = payload.data?.message_id;
  if (!messageId) {
    throw new Error(payload.msg ?? "Feishu response did not include a message id");
  }
  return messageId;
}

async function parseJsonResponse(response: Response): Promise<FeishuMessageResponse> {
  const payload = (await response.json()) as FeishuMessageResponse;
  if (!response.ok || payload.code) {
    throw new Error(payload.msg ?? `Feishu API returned HTTP ${response.status}`);
  }
  return payload;
}

export function signFeishuWebhookBody(timestamp: string, nonce: string, encryptKey: string, body: string): string {
  return createHash("sha256")
    .update(`${timestamp}${nonce}${encryptKey}${body}`)
    .digest("hex");
}

export function verifyFeishuWebhookSignature(input: {
  body: string;
  timestamp: string;
  nonce: string;
  signature: string;
  encryptKey?: string;
}): boolean {
  if (!input.encryptKey) {
    return false;
  }

  const expected = signFeishuWebhookBody(input.timestamp, input.nonce, input.encryptKey, input.body);
  if (expected.length !== input.signature.length) {
    return false;
  }

  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) {
    mismatch |= expected.charCodeAt(index) ^ input.signature.charCodeAt(index);
  }
  return mismatch === 0;
}

function actionPayloadFromBody(body: Record<string, unknown>): FeishuCardActionPayload {
  const nestedValue =
    (body.action as Record<string, unknown> | undefined)?.value ??
    (body.event as Record<string, unknown> | undefined)?.action;
  const value = (nestedValue ?? {}) as Record<string, unknown>;
  const action = String(value.action ?? "");
  if (action !== "approve" && action !== "reject" && action !== "snooze") {
    throw new Error("Unsupported Feishu action payload");
  }

  const operator =
    ((body.operator as Record<string, unknown> | undefined)?.operator_id as Record<string, unknown> | undefined)
      ?.open_id ??
    ((body.open_id as string | undefined) ?? undefined);

  return {
    action,
    incidentId: String(value.incidentId ?? ""),
    operatorId: operator ? String(operator) : undefined
  };
}

export function parseFeishuWebhookBody(body: Record<string, unknown>): {
  challenge?: string;
  actionPayload?: FeishuCardActionPayload;
} {
  if (body.type === "url_verification" && typeof body.challenge === "string") {
    return { challenge: body.challenge };
  }

  return {
    actionPayload: actionPayloadFromBody(body)
  };
}

export class NoopFeishuChannel implements FeishuChannel {
  async sendIncidentCard(incident: Incident, config: FeishuConfig | null): Promise<FeishuCardReceipt | null> {
    if (!config) {
      return null;
    }

    return {
      channel: "feishu",
      messageId: `feishu-${incident.id}`,
      target: this.normalizeConversationTarget(config.defaultChatTarget),
      card: renderIncidentCard(incident)
    };
  }

  async updateIncidentCard(): Promise<void> {}

  async sendThreadReply(): Promise<void> {}

  async handleCardAction(payload: FeishuCardActionPayload): Promise<FeishuCardActionPayload> {
    return payload;
  }

  async resolveOperatorIdentity(openId: string): Promise<FeishuOperatorIdentity | null> {
    return {
      operatorId: openId,
      displayName: openId
    };
  }

  normalizeConversationTarget(target: string): string {
    return normalizeConversationTarget(target);
  }
}

export class HttpFeishuChannel implements FeishuChannel {
  private tokenCache: { value: string; expiresAt: number } | null = null;
  private tokenRefreshPromise: Promise<string> | null = null;

  constructor(private readonly options?: { fetch?: typeof fetch }) {}

  async sendIncidentCard(incident: Incident, config: FeishuConfig | null): Promise<FeishuCardReceipt | null> {
    if (!config?.appId || !config.appSecret || !config.defaultChatTarget) {
      return null;
    }

    const token = await this.getTenantAccessToken(config);
    const target = parseTarget(config.defaultChatTarget);
    const card = renderIncidentCard(incident);
    const response = await this.fetchFn()(
      `${baseUrlFor(config)}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(target.receiveIdType)}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          receive_id: target.receiveId,
          msg_type: "interactive",
          content: JSON.stringify(buildFeishuInteractiveCard(incident))
        })
      }
    );
    const payload = await parseJsonResponse(response);

    return {
      channel: "feishu",
      messageId: parseMessageId(payload),
      target: this.normalizeConversationTarget(config.defaultChatTarget),
      card
    };
  }

  async updateIncidentCard(incident: Incident, receipt: FeishuCardReceipt, config: FeishuConfig | null): Promise<void> {
    if (!config?.appId || !config.appSecret) {
      return;
    }

    const token = await this.getTenantAccessToken(config);
    const response = await this.fetchFn()(`${baseUrlFor(config)}/open-apis/im/v1/messages/${receipt.messageId}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        content: JSON.stringify(buildFeishuInteractiveCard(incident))
      })
    });
    await parseJsonResponse(response);
  }

  async sendThreadReply(
    incident: Incident,
    receipt: FeishuCardReceipt,
    message: string,
    config: FeishuConfig | null
  ): Promise<void> {
    if (!config?.appId || !config.appSecret) {
      return;
    }

    const token = await this.getTenantAccessToken(config);
    const target = parseTarget(receipt.target);
    const response = await this.fetchFn()(
      `${baseUrlFor(config)}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(target.receiveIdType)}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          receive_id: target.receiveId,
          msg_type: "text",
          content: JSON.stringify({ text: `[${incident.status}] ${message}` })
        })
      }
    );
    await parseJsonResponse(response);
  }

  async handleCardAction(payload: FeishuCardActionPayload): Promise<FeishuCardActionPayload> {
    return payload;
  }

  async resolveOperatorIdentity(openId: string, config?: FeishuConfig | null): Promise<FeishuOperatorIdentity | null> {
    if (!config?.appId || !config.appSecret) {
      return {
        operatorId: openId,
        displayName: openId
      };
    }

    try {
      const token = await this.getTenantAccessToken(config);
      const response = await this.fetchFn()(
        `${baseUrlFor(config)}/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`
          }
        }
      );

      if (!response.ok) {
        return {
          operatorId: openId,
          displayName: openId
        };
      }

      const payload = (await response.json()) as {
        data?: {
          user?: {
            name?: string;
            open_id?: string;
          };
        };
      };

      return {
        operatorId: payload.data?.user?.open_id ?? openId,
        displayName: payload.data?.user?.name ?? openId
      };
    } catch {
      return {
        operatorId: openId,
        displayName: openId
      };
    }
  }

  normalizeConversationTarget(target: string): string {
    return normalizeConversationTarget(target);
  }

  private async getTenantAccessToken(config: FeishuConfig): Promise<string> {
    if (this.tokenCache && this.tokenCache.expiresAt > Date.now()) {
      return this.tokenCache.value;
    }

    if (this.tokenRefreshPromise) {
      return this.tokenRefreshPromise;
    }

    this.tokenRefreshPromise = (async () => {
      const response = await this.fetchFn()(`${baseUrlFor(config)}/open-apis/auth/v3/tenant_access_token/internal`, {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          app_id: config.appId,
          app_secret: config.appSecret
        })
      });
      const payload = (await response.json()) as {
        code?: number;
        msg?: string;
        tenant_access_token?: string;
      };

      if (!response.ok || payload.code || !payload.tenant_access_token) {
        throw new Error(payload.msg ?? `Feishu auth failed with HTTP ${response.status}`);
      }

      this.tokenCache = {
        value: payload.tenant_access_token,
        expiresAt: Date.now() + 90 * 1000
      };

      return payload.tenant_access_token;
    })();

    try {
      return await this.tokenRefreshPromise;
    } finally {
      this.tokenRefreshPromise = null;
    }
  }

  private fetchFn(): typeof fetch {
    return this.options?.fetch ?? fetch;
  }
}
