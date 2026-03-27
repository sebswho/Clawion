import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createDefaultConfig, loadClawionConfig, saveClawionConfig } from "../src/config.ts";

describe("config", () => {
  test("loads file config and lets environment values override it", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "clawion-config-"));
    const configPath = join(tempDir, "clawion.json");

    try {
      const baseConfig = createDefaultConfig({ configPath });
      baseConfig.llm.model = "from-file";
      baseConfig.llm.baseUrl = "https://llm.example.test/v1";
      baseConfig.llm.apiKey = "file-key";
      baseConfig.callbacks.publicBaseUrl = "https://file.example.test";
      await saveClawionConfig(baseConfig, configPath);

      const loaded = await loadClawionConfig({
        configPath,
        env: {
          CLAWION_LLM_MODEL: "from-env",
          CLAWION_CALLBACKS_PUBLIC_BASE_URL: "https://env.example.test"
        }
      });

      expect(loaded.llm.baseUrl).toBe("https://llm.example.test/v1");
      expect(loaded.llm.model).toBe("from-env");
      expect(loaded.llm.apiKey).toBeUndefined();
      expect(loaded.callbacks.publicBaseUrl).toBe("https://env.example.test");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("writes a human-editable config file", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "clawion-config-write-"));
    const configPath = join(tempDir, "clawion.json");

    try {
      const config = createDefaultConfig({ configPath });
      config.feishu.appId = "cli_demo";
      config.feishu.appSecret = "secret_demo";

      await saveClawionConfig(config, configPath);

      const saved = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      expect(saved.version).toBe(1);
      expect(saved.feishu).toMatchObject({
        appId: "cli_demo"
      });
      expect((saved.feishu as Record<string, unknown>).appSecret).toBeUndefined();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("restores secrets from environment without writing them to disk", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "clawion-config-secrets-"));
    const configPath = join(tempDir, "clawion.json");

    try {
      const config = createDefaultConfig({ configPath });
      config.llm.apiKey = "file-llm-key";
      config.feishu.appId = "cli_demo";
      config.feishu.appSecret = "secret_demo";
      config.feishu.callbackToken = "callback_demo";
      config.feishu.encryptKey = "encrypt_demo";
      config.api.bearerToken = "bearer_demo";

      await saveClawionConfig(config, configPath);

      const saved = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      expect((saved.llm as Record<string, unknown>).apiKey).toBeUndefined();
      expect((saved.api as Record<string, unknown>).bearerToken).toBeUndefined();
      expect((saved.feishu as Record<string, unknown>).appSecret).toBeUndefined();
      expect((saved.feishu as Record<string, unknown>).callbackToken).toBeUndefined();
      expect((saved.feishu as Record<string, unknown>).encryptKey).toBeUndefined();

      const loaded = await loadClawionConfig({
        configPath,
        env: {
          CLAWION_LLM_API_KEY: "env-llm-key",
          CLAWION_FEISHU_APP_SECRET: "env-feishu-secret",
          CLAWION_FEISHU_CALLBACK_TOKEN: "env-callback-token",
          CLAWION_FEISHU_ENCRYPT_KEY: "env-encrypt-key",
          CLAWION_API_BEARER_TOKEN: "env-bearer-token"
        }
      });

      expect(loaded.llm.apiKey).toBe("env-llm-key");
      expect(loaded.feishu.appSecret).toBe("env-feishu-secret");
      expect(loaded.feishu.callbackToken).toBe("env-callback-token");
      expect(loaded.feishu.encryptKey).toBe("env-encrypt-key");
      expect(loaded.api.bearerToken).toBe("env-bearer-token");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
