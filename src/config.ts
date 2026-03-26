import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { homedir } from "node:os";
import type { ClawionConfig, FeishuConfig } from "./domain/types.ts";

function defaultConfigPath(): string {
  return `${homedir()}/.clawion/clawion.json`;
}

function defaultSqlitePath(): string {
  return `${homedir()}/.clawion/clawion.sqlite`;
}

function defaultLogPath(): string {
  return `${homedir()}/.clawion/logs`;
}

function mergeConfig<T>(base: T, patch: Partial<T>): T {
  const output = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) {
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const current = output[key];
      output[key] = mergeConfig(
        (current && typeof current === "object" ? current : {}) as Record<string, unknown>,
        value as Record<string, unknown>
      );
      continue;
    }
    output[key] = value;
  }
  return output as T;
}

function readEnvNumber(env: Record<string, string | undefined>, key: string): number | undefined {
  const value = env[key];
  if (!value) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function envConfig(env: Record<string, string | undefined>): Partial<ClawionConfig> {
  const llmTimeoutMs = readEnvNumber(env, "CLAWION_LLM_TIMEOUT_MS");
  const heartbeatIntervalMs = readEnvNumber(env, "CLAWION_DAEMON_HEARTBEAT_INTERVAL_MS");
  const dedupeWindowMs = readEnvNumber(env, "CLAWION_DAEMON_DEDUPE_WINDOW_MS");

  const output: Partial<ClawionConfig> = {};

  if (
    env.CLAWION_LLM_PROVIDER ||
    env.CLAWION_LLM_BASE_URL ||
    env.CLAWION_LLM_API_KEY ||
    env.CLAWION_LLM_MODEL ||
    llmTimeoutMs !== undefined
  ) {
    const llmPatch: Partial<ClawionConfig["llm"]> = {};
    if (env.CLAWION_LLM_PROVIDER) {
      llmPatch.provider = env.CLAWION_LLM_PROVIDER;
    }
    if (env.CLAWION_LLM_BASE_URL) {
      llmPatch.baseUrl = env.CLAWION_LLM_BASE_URL;
    }
    if (env.CLAWION_LLM_API_KEY) {
      llmPatch.apiKey = env.CLAWION_LLM_API_KEY;
    }
    if (env.CLAWION_LLM_MODEL) {
      llmPatch.model = env.CLAWION_LLM_MODEL;
    }
    if (llmTimeoutMs !== undefined) {
      llmPatch.timeoutMs = llmTimeoutMs;
    }
    output.llm = llmPatch as ClawionConfig["llm"];
  }

  if (env.CLAWION_CALLBACKS_PUBLIC_BASE_URL) {
    output.callbacks = {
      publicBaseUrl: env.CLAWION_CALLBACKS_PUBLIC_BASE_URL
    } as ClawionConfig["callbacks"];
  }

  if (
    heartbeatIntervalMs !== undefined ||
    dedupeWindowMs !== undefined ||
    env.CLAWION_LOG_LEVEL
  ) {
    const daemonPatch: Partial<ClawionConfig["daemon"]> = {};
    if (heartbeatIntervalMs !== undefined) {
      daemonPatch.heartbeatIntervalMs = heartbeatIntervalMs;
    }
    if (dedupeWindowMs !== undefined) {
      daemonPatch.dedupeWindowMs = dedupeWindowMs;
    }
    if (env.CLAWION_LOG_LEVEL) {
      daemonPatch.logLevel = env.CLAWION_LOG_LEVEL as ClawionConfig["daemon"]["logLevel"];
    }
    output.daemon = daemonPatch as ClawionConfig["daemon"];
  }

  return output;
}

export function createDefaultConfig(options?: { configPath?: string }): ClawionConfig {
  const configPath = options?.configPath ?? defaultConfigPath();
  const feishu: FeishuConfig = {
    appId: "",
    appSecret: "",
    domain: "feishu",
    tenantMode: "china",
    defaultChatTarget: "",
    approvalOperators: [],
    severityThreshold: "high",
    dedupeWindowMs: 300_000
  };

  return {
    version: 1,
    llm: {
      provider: "openai-compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      timeoutMs: 15_000
    },
    feishu,
    daemon: {
      heartbeatIntervalMs: 60_000,
      dedupeWindowMs: 300_000,
      logLevel: "info"
    },
    host: {
      supportedOs: ["ubuntu", "debian"],
      runtime: "bun"
    },
    callbacks: {
      feishuWebhookPath: "/webhooks/feishu/card-action"
    },
    storage: {
      configPath,
      sqlitePath: defaultSqlitePath(),
      logPath: defaultLogPath()
    }
  };
}

export async function loadClawionConfig(options?: {
  configPath?: string;
  env?: Record<string, string | undefined>;
}): Promise<ClawionConfig> {
  const configPath = options?.configPath ?? defaultConfigPath();
  const env = options?.env ?? process.env;
  let filePatch: Partial<ClawionConfig> = {};

  try {
    const file = Bun.file(configPath);
    if (await file.exists()) {
      filePatch = (await file.json()) as Partial<ClawionConfig>;
    }
  } catch {
    filePatch = {};
  }

  const base = createDefaultConfig({ configPath });
  const merged = mergeConfig(base, filePatch);
  return mergeConfig(merged, envConfig(env));
}

export async function saveClawionConfig(config: ClawionConfig, configPath = config.storage.configPath): Promise<void> {
  mkdirSync(dirname(configPath), { recursive: true });
  const serialized = JSON.stringify(
    config,
    (_key, value) => {
      if (value === undefined) {
        return undefined;
      }
      return value;
    },
    2
  );
  await Bun.write(configPath, `${serialized}\n`);
}
