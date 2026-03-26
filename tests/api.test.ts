import { describe, expect, test } from "bun:test";
import { handleApiRequest } from "../src/api/server.ts";
import { runCli } from "../src/cli.ts";
import { NoopFeishuChannel } from "../src/channels/feishu.ts";
import { createMemoryHistoryStore } from "./helpers/memory-history-store.ts";
import { createFakeShell } from "./helpers/fake-shell.ts";

describe("api", () => {
  test("serves incident list, replay, approval actions, and SSE", async () => {
    const store = createMemoryHistoryStore();
    const shell = createFakeShell({
      "systemctl is-active nginx.service": { exitCode: 0, stdout: "inactive" },
      "systemctl restart nginx.service": { exitCode: 0, stdout: "" }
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

    const snoozeResponse = await handleApiRequest(
      new Request(`http://localhost/api/incidents/${incidentId}/snooze`, { method: "POST" }),
      { shell, store, feishu }
    );
    expect(snoozeResponse.status).toBe(200);
    const snoozedPayload = await snoozeResponse.json();
    expect(snoozedPayload.incident.status).toBe("snoozed");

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
});
