import { describe, expect, test } from "bun:test";
import { handleApiRequest } from "../src/api/server.ts";
import { runCli } from "../src/cli.ts";
import { NoopFeishuChannel, signFeishuWebhookBody } from "../src/channels/feishu.ts";
import { createDefaultConfig } from "../src/config.ts";
import { createMemoryHistoryStore } from "./helpers/memory-history-store.ts";
import { createFakeShell } from "./helpers/fake-shell.ts";

describe("api", () => {
  test("serves incident list, replay, approval actions, and SSE", async () => {
    const store = createMemoryHistoryStore();
    const shell = createFakeShell({
      "systemctl is-active 'nginx.service'": { exitCode: 0, stdout: "inactive" },
      "systemctl restart 'nginx.service'": { exitCode: 0, stdout: "" }
    });
    const feishu = new NoopFeishuChannel();

    const injectResult = await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history: store,
      feishu
    });
    expect(injectResult.exitCode).toBe(0);
    const incidentId = JSON.parse(injectResult.stdout).incident.id as string;

    const listResponse = await handleApiRequest(
      new Request("http://localhost/api/incidents"),
      { shell, store, feishu }
    );
    expect(listResponse.status).toBe(200);
    const listPayload = await listResponse.json();
    expect(listPayload.incidents).toHaveLength(1);
    expect(listPayload.incidents[0].status).toBe("waiting-approval");

    const replayResponse = await handleApiRequest(
      new Request(`http://localhost/api/incidents/${incidentId}/replay`),
      { shell, store, feishu }
    );
    expect(replayResponse.status).toBe(200);
    expect(replayResponse.headers.get("content-type")).toContain("text/html");
    expect(await replayResponse.text()).toContain("Incident Replay");

    const streamResponse = await handleApiRequest(
      new Request("http://localhost/api/stream"),
      { shell, store, feishu }
    );
    expect(streamResponse.status).toBe(200);
    expect(streamResponse.headers.get("content-type")).toContain("text/event-stream");
  });

  test("requires bearer auth for write routes and allows configured tokens", async () => {
    const store = createMemoryHistoryStore();
    const shell = createFakeShell({
      "systemctl is-active 'nginx.service'": { exitCode: 0, stdout: "inactive" },
      "systemctl restart 'nginx.service'": { exitCode: 0, stdout: "" }
    });
    const feishu = new NoopFeishuChannel();

    const injectResult = await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history: store,
      feishu
    });
    const incidentId = JSON.parse(injectResult.stdout).incident.id as string;

    const unauthorizedResponse = await handleApiRequest(
      new Request(`http://localhost/api/incidents/${incidentId}/snooze`, { method: "POST" }),
      { shell, store, feishu } as never
    );
    expect(unauthorizedResponse.status).toBe(503);

    const apiConfig = createDefaultConfig().api;
    apiConfig.bearerToken = "clawion-token";

    const wrongTokenResponse = await handleApiRequest(
      new Request(`http://localhost/api/incidents/${incidentId}/snooze`, {
        method: "POST",
        headers: {
          authorization: "Bearer wrong-token"
        }
      }),
      { shell, store, feishu, config: { api: apiConfig } } as never
    );
    expect(wrongTokenResponse.status).toBe(401);

    const authorizedResponse = await handleApiRequest(
      new Request(`http://localhost/api/incidents/${incidentId}/snooze`, {
        method: "POST",
        headers: {
          authorization: "Bearer clawion-token"
        }
      }),
      { shell, store, feishu, config: { api: apiConfig } } as never
    );
    expect(authorizedResponse.status).toBe(200);
    const authorizedPayload = await authorizedResponse.json();
    expect(authorizedPayload.incident.status).toBe("snoozed");
  });

  test("serves health endpoints and handles signed feishu approval callbacks", async () => {
    const store = createMemoryHistoryStore();
    const shell = createFakeShell({
      "systemctl is-active 'nginx.service'": { exitCode: 0, stdout: "inactive" },
      "systemctl restart 'nginx.service'": { exitCode: 0, stdout: "" }
    });
    const feishu = new NoopFeishuChannel();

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
        "--callback-token",
        "verify_demo",
        "--encrypt-key",
        "encrypt_demo",
        "--json"
      ],
      { shell, history: store, feishu }
    );

    const injectResult = await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history: store,
      feishu
    });
    const incidentId = JSON.parse(injectResult.stdout).incident.id as string;

    const healthResponse = await handleApiRequest(
      new Request("http://localhost/healthz"),
      { shell, store, feishu }
    );
    expect(healthResponse.status).toBe(200);
    expect((await healthResponse.json()).ok).toBe(true);

    const readyResponse = await handleApiRequest(
      new Request("http://localhost/readyz"),
      { shell, store, feishu }
    );
    expect(readyResponse.status).toBe(200);
    expect((await readyResponse.json()).ok).toBe(true);

    const callbackBody = JSON.stringify({
      token: "verify_demo",
      action: {
        value: {
          action: "approve",
          incidentId
        }
      },
      operator: {
        operator_id: {
          open_id: "ou_demo"
        }
      }
    });
    const timestamp = "1710000000";
    const nonce = "nonce-demo";
    const signature = signFeishuWebhookBody(timestamp, nonce, "encrypt_demo", callbackBody);

    const callbackResponse = await handleApiRequest(
      new Request("http://localhost/webhooks/feishu/card-action", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lark-request-timestamp": timestamp,
          "x-lark-request-nonce": nonce,
          "x-lark-signature": signature
        },
        body: callbackBody
      }),
      { shell, store, feishu }
    );

    expect(callbackResponse.status).toBe(200);
    const callbackPayload = await callbackResponse.json();
    expect(callbackPayload.incident.status).toBe("resolved");
    expect(callbackPayload.execution.decision).toBe("executed");
  });

  test("rejects feishu webhook requests when no authentication factor is configured", async () => {
    const store = createMemoryHistoryStore();
    const shell = createFakeShell({});
    const feishu = new NoopFeishuChannel();

    const callbackResponse = await handleApiRequest(
      new Request("http://localhost/webhooks/feishu/card-action", {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          action: {
            value: {
              action: "approve",
              incidentId: "incident-1"
            }
          }
        })
      }),
      { shell, store, feishu } as never
    );

    expect(callbackResponse.status).toBe(401);
  });

  test("requires all configured feishu webhook checks to pass", async () => {
    const store = createMemoryHistoryStore();
    const shell = createFakeShell({
      "systemctl is-active 'nginx.service'": { exitCode: 0, stdout: "inactive" },
      "systemctl restart 'nginx.service'": { exitCode: 0, stdout: "" }
    });
    const feishu = new NoopFeishuChannel();

    await store.saveFeishuConfig?.({
      appId: "cli_demo",
      appSecret: "secret_demo",
      domain: "feishu",
      tenantMode: "china",
      defaultChatTarget: "chat_id:oc_demo_ops",
      approvalOperators: [],
      severityThreshold: "high",
      dedupeWindowMs: 300_000,
      callbackToken: "verify_demo",
      encryptKey: "encrypt_demo"
    });

    const injectResult = await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history: store,
      feishu
    });
    const incidentId = JSON.parse(injectResult.stdout).incident.id as string;

    const callbackBody = JSON.stringify({
      token: "wrong-token",
      action: {
        value: {
          action: "approve",
          incidentId
        }
      }
    });

    const callbackResponse = await handleApiRequest(
      new Request("http://localhost/webhooks/feishu/card-action", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lark-request-timestamp": "1710000000",
          "x-lark-request-nonce": "nonce-demo",
          "x-lark-signature": signFeishuWebhookBody("1710000000", "nonce-demo", "encrypt_demo", callbackBody)
        },
        body: callbackBody
      }),
      { shell, store, feishu } as never
    );

    expect(callbackResponse.status).toBe(401);
  });

  test("rate limits repeated webhook actions from the same client", async () => {
    const store = createMemoryHistoryStore();
    const shell = createFakeShell({});
    const feishu = new NoopFeishuChannel();

    await store.saveFeishuConfig?.({
      appId: "cli_demo",
      appSecret: "secret_demo",
      domain: "feishu",
      tenantMode: "china",
      defaultChatTarget: "chat_id:oc_demo_ops",
      approvalOperators: [],
      severityThreshold: "high",
      dedupeWindowMs: 300_000,
      callbackToken: "verify_demo"
    });

    const apiConfig = createDefaultConfig().api;
    apiConfig.webhookRateLimitMax = 1;
    apiConfig.webhookRateLimitWindowMs = 60_000;

    const request = () =>
      handleApiRequest(
        new Request("http://localhost/webhooks/feishu/card-action", {
          method: "POST",
          headers: {
            "content-type": "application/json"
          },
          body: JSON.stringify({
            token: "verify_demo",
            challenge: "demo-challenge",
            type: "url_verification"
          })
        }),
        {
          shell,
          store,
          feishu,
          config: { api: apiConfig },
          requestIp: () => "127.0.0.1"
        } as never
      );

    const firstResponse = await request();
    expect(firstResponse.status).toBe(200);

    const secondResponse = await request();
    expect(secondResponse.status).toBe(429);
  });

  test("escapes replay html output", async () => {
    const store = createMemoryHistoryStore();
    const shell = createFakeShell({});
    const feishu = new NoopFeishuChannel();

    const injectResult = await runCli(["demo", "inject", "systemd-failed", "--json"], {
      shell,
      history: store,
      feishu
    });
    const incidentId = JSON.parse(injectResult.stdout).incident.id as string;
    const incident = await store.getIncident(incidentId);
    if (!incident) {
      throw new Error("Expected demo incident to exist");
    }
    incident.summary = `<script>alert("owned")</script>`;
    await store.upsertIncident(incident);

    const replayResponse = await handleApiRequest(
      new Request(`http://localhost/api/incidents/${incidentId}/replay`),
      { shell, store, feishu }
    );

    expect(replayResponse.status).toBe(200);
    const html = await replayResponse.text();
    expect(html).toContain("&lt;script&gt;alert(&quot;owned&quot;)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(\"owned\")</script>");
  });
});
