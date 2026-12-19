import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseYamlFile } from "@notch/workflow";
import {
  listMaskedSecrets,
  revealSecretValue,
  saveSecretsMap,
} from "../server/index.ts";

let tempDir: string | undefined;

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

describe("SecretsService", () => {
  it("masks secret values in list output and reveals only explicit keys", () => {
    const secrets = {
      discord: { webhook: "https://discord.com/api/webhooks/123/abc" },
      openai: { apiKey: "sk-secret-key" },
    };

    const listed = listMaskedSecrets("/tmp/secrets.yaml", secrets);
    expect(listed.entries).toEqual([
      {
        service: "discord",
        key: "webhook",
        hasValue: true,
        reference: "={{ $secrets.discord.webhook }}",
      },
      {
        service: "openai",
        key: "apiKey",
        hasValue: true,
        reference: "={{ $secrets.openai.apiKey }}",
      },
    ]);
    expect(JSON.stringify(listed)).not.toContain("sk-secret-key");

    const revealed = revealSecretValue(secrets, "openai", "apiKey");
    expect(revealed.ok).toBe(true);
    expect(revealed.value).toBe("sk-secret-key");

    const missing = revealSecretValue(secrets, "openai", "nope");
    expect(missing.ok).toBe(false);
  });

  it("saves secrets atomically with 0o600 permissions and rejects invalid names", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "notch-secrets-"));
    const secretsPath = join(tempDir, "secrets.yaml");

    await saveSecretsMap(secretsPath, {
      github: { token: "ghp_test_token" },
    });

    const info = await stat(secretsPath);
    if (process.platform !== "win32") {
      expect(info.mode & 0o777).toBe(0o600);
    }

    const loaded = await parseYamlFile(secretsPath);
    expect(loaded).toEqual({ github: { token: "ghp_test_token" } });

    await expect(
      saveSecretsMap(secretsPath, { "bad/service": { k: "v" } }),
    ).rejects.toThrow();
  });
});
