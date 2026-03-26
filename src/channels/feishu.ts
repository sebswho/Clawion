import type { ApprovalRequest, FeishuConfig, Incident } from "../domain/types.ts";

export interface FeishuCardReceipt {
  messageId: string;
  target: string;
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
  resolveOperatorIdentity(openId: string): Promise<FeishuOperatorIdentity | null>;
  normalizeConversationTarget(target: string): string;
}

export function normalizeConversationTarget(target: string): string {
  return target.replace(/^(feishu|lark):/i, "");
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
      whySafe: incident.proposal.whySafe,
      operatorExplanation: incident.proposal.operatorExplanation,
      evidence: incident.signal.evidence,
      playbookId: incident.proposal.playbookId
    },
    actions: incident.approvalRequest?.status === "pending" ? ["approve", "reject", "snooze"] : []
  };
}

export class NoopFeishuChannel implements FeishuChannel {
  async sendIncidentCard(incident: Incident, config: FeishuConfig | null): Promise<FeishuCardReceipt | null> {
    if (!config) {
      return null;
    }

    return {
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
