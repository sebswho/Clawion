import {
  approveIncident,
  rejectIncident,
  renderIncidentReplay,
  snoozeIncident
} from "../incidents/orchestrator.ts";
import { createDefaultConfig } from "../config.ts";
import type { ClawionConfig, ClawionStore } from "../domain/types.ts";
import type { ShellAdapter } from "../system/shell.ts";
import type { FeishuChannel } from "../channels/feishu.ts";
import { parseFeishuWebhookBody, verifyFeishuWebhookSignature } from "../channels/feishu.ts";

export interface ApiDependencies {
  shell: ShellAdapter;
  store: ClawionStore;
  feishu: FeishuChannel;
  config?: Pick<ClawionConfig, "api">;
  requestIp?: (request: Request) => string | null;
}

const DEFAULT_API_CONFIG = createDefaultConfig().api;
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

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
    `<!doctype html><html><head><meta charset="utf-8"><title>Incident Replay</title></head><body><pre>${escapeHtml(body)}</pre></body></html>`,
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

function badRequest(message: string): Response {
  return jsonResponse({ error: message }, 400);
}

function tooManyRequests(message: string): Response {
  return jsonResponse({ error: message }, 429);
}

function serviceUnavailable(message: string): Response {
  return jsonResponse({ error: message }, 503);
}

function internalError(): Response {
  return jsonResponse({ error: "Internal server error" }, 500);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function constantTimeEquals(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }

  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

function apiConfigFrom(dependencies: ApiDependencies): ClawionConfig["api"] {
  return dependencies.config?.api ?? DEFAULT_API_CONFIG;
}

function bearerTokenFrom(request: Request): string | null {
  const authorization = request.headers.get("authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? null;
}

function requireBearerAuth(request: Request, dependencies: ApiDependencies): Response | null {
  const apiConfig = apiConfigFrom(dependencies);
  if (!apiConfig.bearerToken) {
    return serviceUnavailable("API bearer token is not configured");
  }

  const token = bearerTokenFrom(request);
  if (!token || !constantTimeEquals(token, apiConfig.bearerToken)) {
    return unauthorized("Invalid API bearer token");
  }

  return null;
}

function applyRateLimit(
  request: Request,
  dependencies: ApiDependencies,
  bucketName: string,
  windowMs: number,
  maxRequests: number
): Response | null {
  const clientIp = dependencies.requestIp?.(request);
  if (!clientIp || windowMs <= 0 || maxRequests <= 0) {
    return null;
  }

  const key = `${bucketName}:${request.method}:${new URL(request.url).pathname}:${clientIp}`;
  const now = Date.now();
  const current = rateLimitBuckets.get(key);
  if (!current || current.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }

  if (current.count >= maxRequests) {
    return tooManyRequests("Rate limit exceeded");
  }

  current.count += 1;
  return null;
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

async function handleApiRequestInternal(request: Request, dependencies: ApiDependencies): Promise<Response> {
  const url = new URL(request.url);
  const apiConfig = apiConfigFrom(dependencies);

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
    const rateLimitResponse = applyRateLimit(
      request,
      dependencies,
      "webhook",
      apiConfig.webhookRateLimitWindowMs,
      apiConfig.webhookRateLimitMax
    );
    if (rateLimitResponse) {
      return rateLimitResponse;
    }

    const config = await dependencies.store.getFeishuConfig?.();
    const body = await request.text();
    const signature = request.headers.get("x-lark-signature") ?? "";
    const timestamp = request.headers.get("x-lark-request-timestamp") ?? "";
    const nonce = request.headers.get("x-lark-request-nonce") ?? "";

    if (!config?.callbackToken && !config?.encryptKey) {
      return unauthorized("Feishu webhook authentication is not configured");
    }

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

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body) as Record<string, unknown>;
    } catch {
      return badRequest("Invalid JSON payload");
    }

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
    return notFound("Route not found");
  }

  const incident = await dependencies.store.getIncident(match.incidentId);
  if (!incident) {
    return notFound("Incident not found");
  }

  if (request.method === "GET" && !match.action) {
    return jsonResponse({ incident });
  }

  if (request.method === "GET" && match.action === "replay") {
    return htmlResponse(renderIncidentReplay(incident));
  }

  if (request.method === "POST" && match.action === "approve") {
    const authResponse = requireBearerAuth(request, dependencies);
    if (authResponse) {
      return authResponse;
    }
    const rateLimitResponse = applyRateLimit(
      request,
      dependencies,
      "incident-action",
      apiConfig.actionRateLimitWindowMs,
      apiConfig.actionRateLimitMax
    );
    if (rateLimitResponse) {
      return rateLimitResponse;
    }
    const payload = await approveIncident({
      incidentId: incident.id,
      shell: dependencies.shell,
      store: dependencies.store,
      feishu: dependencies.feishu
    });
    return jsonResponse(payload);
  }

  if (request.method === "POST" && match.action === "reject") {
    const authResponse = requireBearerAuth(request, dependencies);
    if (authResponse) {
      return authResponse;
    }
    const rateLimitResponse = applyRateLimit(
      request,
      dependencies,
      "incident-action",
      apiConfig.actionRateLimitWindowMs,
      apiConfig.actionRateLimitMax
    );
    if (rateLimitResponse) {
      return rateLimitResponse;
    }
    const updatedIncident = await rejectIncident({
      incidentId: incident.id,
      store: dependencies.store,
      feishu: dependencies.feishu
    });
    return jsonResponse({ incident: updatedIncident });
  }

  if (request.method === "POST" && match.action === "snooze") {
    const authResponse = requireBearerAuth(request, dependencies);
    if (authResponse) {
      return authResponse;
    }
    const rateLimitResponse = applyRateLimit(
      request,
      dependencies,
      "incident-action",
      apiConfig.actionRateLimitWindowMs,
      apiConfig.actionRateLimitMax
    );
    if (rateLimitResponse) {
      return rateLimitResponse;
    }
    const updatedIncident = await snoozeIncident({
      incidentId: incident.id,
      store: dependencies.store,
      feishu: dependencies.feishu
    });
    return jsonResponse({ incident: updatedIncident });
  }

  return notFound("Route not found");
}

export async function handleApiRequest(request: Request, dependencies: ApiDependencies): Promise<Response> {
  try {
    return await handleApiRequestInternal(request, dependencies);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return badRequest("Invalid JSON payload");
    }
    if (error instanceof Error) {
      if (error.message.startsWith("Incident not found:")) {
        return notFound("Incident not found");
      }
      if (error.message.startsWith("Incident is not waiting for approval:")) {
        return jsonResponse({ error: "Incident is not waiting for approval" }, 409);
      }
    }
    return internalError();
  }
}

export function startApiServer(port: number, dependencies: ApiDependencies): BunServer {
  const apiConfig = apiConfigFrom(dependencies);
  return Bun.serve({
    port,
    hostname: apiConfig.bindHost,
    fetch(request: Request, server: BunServer) {
      return handleApiRequest(request, {
        ...dependencies,
        requestIp: (incomingRequest) => server.requestIP?.(incomingRequest)?.address ?? null
      });
    }
  });
}
