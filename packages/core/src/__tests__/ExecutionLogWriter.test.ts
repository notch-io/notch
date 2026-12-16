import { afterEach, describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSecretList,
  ExecutionLogWriter,
  redactLogValue,
} from "../logging/index.ts";

describe("ExecutionLogWriter", () => {
  const logDir = join(tmpdir(), `notch-log-test-${Date.now()}`);
  const logFile = join(logDir, "workflow.log");

  afterEach(async () => {
    await rm(logDir, { recursive: true, force: true });
  });

  it("redacts sensitive keys, raw/URL/base64 secrets, and avoids false positives on 'true'", () => {
    const secrets = buildSecretList({
      FLAG: "true",
      API_KEY: "secret/value+1",
    });
    const sanitized = redactLogValue(
      {
        headers: {
          authorization: "Bearer secret-abc",
          client_secret: "cs-123",
        },
        note: "this is true",
        encodedUrl: `https://example.com/?k=${encodeURIComponent("secret/value+1")}`,
        encodedB64: Buffer.from("secret/value+1").toString("base64"),
        binary: {
          data: "binary",
          base64: "AAAA",
          size: 248910,
          mimeType: "application/pdf",
        },
      },
      secrets,
    ) as Record<string, unknown>;

    const headers = sanitized.headers as Record<string, unknown>;
    expect(headers.authorization).toBe("***REDACTED***");
    expect(headers.client_secret).toBe("***REDACTED***");
    expect(sanitized.note).toBe("this is true");
    expect(sanitized.encodedUrl).not.toContain(
      encodeURIComponent("secret/value+1"),
    );
    expect(sanitized.encodedB64).toBe("***REDACTED***");
    expect((sanitized.binary as Record<string, unknown>).base64).toBe(
      "<base64: 248910 bytes>",
    );
  });

  it("appends JSONL events atomically and rotates on size limit", async () => {
    const writer = new ExecutionLogWriter(logFile, 0.0001, {
      API_KEY: "super-secret-value",
    });

    await writer.appendStep({
      runId: "run-1",
      workflow: "demo",
      nodeName: "Http",
      status: "success",
      durationMs: 12,
      itemCount: 1,
      detail: { key: "super-secret-value" },
    });

    await writer.appendStep({
      runId: "run-2",
      workflow: "demo",
      nodeName: "Http",
      status: "success",
      durationMs: 8,
      itemCount: 1,
      detail: { ok: true },
    });

    const content = await Bun.file(logFile).text();
    const rotatedExists = await Bun.file(`${logFile}.1`).exists();
    expect(rotatedExists).toBe(true);
    const parsed = JSON.parse(content.trim().split("\n")[0]!) as {
      runId: string;
      node: string;
    };
    expect(parsed.runId).toBe("run-2");
    expect(parsed.node).toBe("Http");
    expect(content).not.toContain("super-secret-value");
  });
});
