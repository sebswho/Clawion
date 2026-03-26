import { describe, expect, test } from "bun:test";
import { NoopFeishuChannel, normalizeConversationTarget, renderIncidentCard } from "../src/channels/feishu.ts";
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
});
