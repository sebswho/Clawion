import {
  approveIncident,
  rejectIncident,
  renderIncidentReplay,
  snoozeIncident
} from "../incidents/orchestrator.ts";
import type { ClawionStore } from "../domain/types.ts";
import type { ShellAdapter } from "../system/shell.ts";
import type { FeishuChannel } from "../channels/feishu.ts";
import { parseFeishuWebhookBody, verifyFeishuWebhookSignature } from "../channels/feishu.ts";

export interface ApiDependencies {
  shell: ShellAdapter;
  store: ClawionStore;
  feishu: FeishuChannel;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8"
    }
  });
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>Incident Replay</title></head><body><pre>${body}</pre></body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8"
      }
    }
  );
}

function notFound(message: string): Response {
  return jsonResponse({ error: message }, 404);
}

function unauthorized(message: string): Response {
  return jsonResponse({ error: message }, 401);
}

function streamResponse(store: ClawionStore): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const incidents = await store.listIncidents();
      controller.enqueue(encoder.encode(`event: ready\ndata: ${JSON.stringify({ incidentCount: incidents.length })}\n\n`));
      controller.close();
    }
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache"
    }
  });
}

function matchIncidentPath(pathname: string): { incidentId: string; action?: string } | null {
  const match = pathname.match(/^\/api\/incidents\/([^/]+)(?:\/([^/]+))?$/);
  if (!match) {
    return null;
  }

  return {
    incidentId: decodeURIComponent(match[1] ?? ""),
    action: match[2]
  };
}

export async function handleApiRequest(request: Request, dependencies: ApiDependencies): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === "GET" && url.pathname === "/healthz") {
    return jsonResponse({ ok: true, status: "healthy" });
  }

  if (request.method === "GET" && url.pathname === "/readyz") {
    return jsonResponse({ ok: true, status: "ready" });
  }

  if (request.method === "GET" && url.pathname === "/api/incidents") {
    const incidents = await dependencies.store.listIncidents();
    return jsonResponse({ incidents });
  }

  if (request.method === "GET" && url.pathname === "/api/stream") {
    return streamResponse(dependencies.store);
  }

  if (request.method === "POST" && url.pathname === "/webhooks/feishu/card-action") {
    const config = await dependencies.store.getFeishuConfig?.();
    const body = await request.text();
    const signature = request.headers.get("x-lark-signature") ?? "";
    const timestamp = request.headers.get("x-lark-request-timestamp") ?? "";
    const nonce = request.headers.get("x-lark-request-nonce") ?? "";

    if (
      config?.encryptKey &&
      !verifyFeishuWebhookSignature({
        body,
        timestamp,
        nonce,
        signature,
        encryptKey: config.encryptKey
      })
    ) {
      return unauthorized("Invalid Feishu webhook signature");
    }

    const payload = JSON.parse(body) as Record<string, unknown>;
    if (config?.callbackToken) {
      const token = (payload.token ?? (payload.header as Record<string, unknown> | undefined)?.token) as
        | string
        | undefined;
      if (token !== config.callbackToken) {
        return unauthorized("Invalid Feishu callback token");
      }
    }

    const parsed = parseFeishuWebhookBody(payload);
    if (parsed.challenge) {
      return jsonResponse({ challenge: parsed.challenge });
    }
    if (!parsed.actionPayload?.incidentId) {
      return jsonResponse({ ok: false, ignored: true });
    }

    const actionPayload = await dependencies.feishu.handleCardAction(parsed.actionPayload);
    if (actionPayload.action === "approve") {
      const approved = await approveIncident({
        incidentId: actionPayload.incidentId,
        shell: dependencies.shell,
        store: dependencies.store,
        feishu: dependencies.feishu,
        operatorId: actionPayload.operatorId
      });
      return jsonResponse(approved);
    }
    if (actionPayload.action === "reject") {
      const incident = await rejectIncident({
        incidentId: actionPayload.incidentId,
        store: dependencies.store,
        feishu: dependencies.feishu,
        operatorId: actionPayload.operatorId
      });
      return jsonResponse({ incident });
    }

    const incident = await snoozeIncident({
      incidentId: actionPayload.incidentId,
      store: dependencies.store,
      feishu: dependencies.feishu,
      operatorId: actionPayload.operatorId
    });
    return jsonResponse({ incident });
  }

  const match = matchIncidentPath(url.pathname);
  if (!match) {
    return notFound(`Unknown route: ${url.pathname}`);
  }

  const incident = await dependencies.store.getIncident(match.incidentId);
  if (!incident) {
    return notFound(`Incident not found: ${match.incidentId}`);
  }

  if (request.method === "GET" && !match.action) {
    return jsonResponse({ incident });
  }

  if (request.method === "GET" && match.action === "replay") {
    return htmlResponse(renderIncidentReplay(incident));
  }

  if (request.method === "POST" && match.action === "approve") {
    const payload = await approveIncident({
      incidentId: incident.id,
      shell: dependencies.shell,
      store: dependencies.store,
      feishu: dependencies.feishu
    });
    return jsonResponse(payload);
  }

  if (request.method === "POST" && match.action === "reject") {
    const updatedIncident = await rejectIncident({
      incidentId: incident.id,
      store: dependencies.store,
      feishu: dependencies.feishu
    });
    return jsonResponse({ incident: updatedIncident });
  }

  if (request.method === "POST" && match.action === "snooze") {
    const updatedIncident = await snoozeIncident({
      incidentId: incident.id,
      store: dependencies.store,
      feishu: dependencies.feishu
    });
    return jsonResponse({ incident: updatedIncident });
  }

  return notFound(`Unsupported route: ${request.method} ${url.pathname}`);
}

export function startApiServer(port: number, dependencies: ApiDependencies): BunServer {
  return Bun.serve({
    port,
    fetch(request: Request) {
      return handleApiRequest(request, dependencies);
    }
  });
}
