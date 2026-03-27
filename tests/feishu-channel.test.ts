import { describe, expect, test } from "bun:test";
import {
  HttpFeishuChannel,
  NoopFeishuChannel,
  normalizeConversationTarget,
  renderIncidentCard,
  signFeishuWebhookBody,
  verifyFeishuWebhookSignature
} from "../src/channels/feishu.ts";
import { runCli } from "../src/cli.ts";
import { createMemoryHistoryStore } from "./helpers/memory-history-store.ts";
import { createFakeShell } from "./helpers/fake-shell.ts";

describe("feishu channel", () => {
  test("renders approval-friendly incident cards and normalizes targets", async () => {
    const store = createMemoryHistoryStore();
    const shell = createFakeShell({});
    const channel = new NoopFeishuChannel();

    await runCli(
      [
        "channels",
        "feishu",
        "connect",
        "--app-id",
        "cli_demo",
        "--app-secret",
        "secret_demo",
        "--target",
        "feishu:ops-room",
        "--json"
      ],
      { shell, history: store, feishu: channel }
    );

    const injectResult = await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history: store,
      feishu: channel
    });
    const incident = JSON.parse(injectResult.stdout).incident;

    const card = renderIncidentCard(incident);
    expect(card.type).toBe("incident-card");
    expect(card.actions).toEqual(["approve", "reject", "snooze"]);
    expect(normalizeConversationTarget("lark:ops-room")).toBe("ops-room");

    const receipt = await channel.sendIncidentCard(incident, (await store.getFeishuConfig?.()) ?? null);
    expect(receipt?.target).toBe("ops-room");
  });

  test("sends and updates real feishu cards through the open api shape", async () => {
    const requests: Array<{ url: string; method: string; body: string }> = [];
    const channel = new HttpFeishuChannel({
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string" ? init.body : "";
        requests.push({ url, method, body });

        if (url.endsWith("/open-apis/auth/v3/tenant_access_token/internal")) {
          return Response.json({
            code: 0,
            tenant_access_token: "tenant-token"
          });
        }

        if (url.includes("/open-apis/im/v1/messages?receive_id_type=chat_id")) {
          return Response.json({
            code: 0,
            data: {
              message_id: "om_123"
            }
          });
        }

        if (url.includes("/open-apis/im/v1/messages/om_123")) {
          return Response.json({
            code: 0,
            data: {}
          });
        }

        throw new Error(`Unexpected Feishu request: ${url}`);
      }
    });

    const store = createMemoryHistoryStore();
    const shell = createFakeShell({});
    await runCli(
      [
        "channels",
        "feishu",
        "connect",
        "--app-id",
        "cli_demo",
        "--app-secret",
        "secret_demo",
        "--target",
        "chat_id:oc_demo_ops",
        "--json"
      ],
      { shell, history: store, feishu: channel }
    );

    const incident = JSON.parse((await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history: store,
      feishu: channel
    })).stdout).incident;
    const config = await store.getFeishuConfig?.();

    const receipt = await channel.sendIncidentCard(incident, config ?? null);
    expect(receipt?.messageId).toBe("om_123");
    expect(requests[1]?.url).toContain("/open-apis/im/v1/messages?receive_id_type=chat_id");
    expect(requests[1]?.body).toContain("\"msg_type\":\"interactive\"");

    await channel.updateIncidentCard(incident, receipt!, config ?? null);
    expect(requests[2]?.method).toBe("PATCH");
    expect(requests[2]?.url).toContain("/open-apis/im/v1/messages/om_123");
  });

  test("verifies feishu webhook signatures with encrypt key semantics", () => {
    const body = JSON.stringify({
      token: "verify_demo",
      action: { value: { action: "approve", incidentId: "incident-1" } }
    });
    const signature = signFeishuWebhookBody("1710000000", "nonce-demo", "encrypt_demo", body);

    expect(verifyFeishuWebhookSignature({
      body,
      timestamp: "1710000000",
      nonce: "nonce-demo",
      signature,
      encryptKey: "encrypt_demo"
    })).toBe(true);

    expect(verifyFeishuWebhookSignature({
      body,
      timestamp: "1710000000",
      nonce: "nonce-demo",
      signature,
      encryptKey: "wrong"
    })).toBe(false);
  });

  test("coalesces concurrent tenant token refreshes", async () => {
    let authRequests = 0;
    const channel = new HttpFeishuChannel({
      fetch: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/open-apis/auth/v3/tenant_access_token/internal")) {
          authRequests += 1;
          await new Promise((resolve) => setTimeout(resolve, 10));
          return Response.json({
            code: 0,
            tenant_access_token: "tenant-token"
          });
        }

        if (url.includes("/open-apis/im/v1/messages?receive_id_type=chat_id")) {
          return Response.json({
            code: 0,
            data: {
              message_id: "om_123"
            }
          });
        }

        throw new Error(`Unexpected Feishu request: ${url} ${init?.method ?? "GET"}`);
      }
    });

    const incident = JSON.parse((await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell: createFakeShell({}),
      history: createMemoryHistoryStore(),
      feishu: new NoopFeishuChannel()
    })).stdout).incident;

    const config = {
      appId: "cli_demo",
      appSecret: "secret_demo",
      domain: "feishu" as const,
      tenantMode: "china" as const,
      defaultChatTarget: "chat_id:oc_demo_ops",
      approvalOperators: [],
      severityThreshold: "high" as const,
      dedupeWindowMs: 300_000
    };

    await Promise.all([
      channel.sendIncidentCard(incident, config),
      channel.sendIncidentCard(incident, config)
    ]);

    expect(authRequests).toBe(1);
  });
});
