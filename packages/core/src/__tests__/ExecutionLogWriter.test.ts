import { afterEach, describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionLogWriter, redactLogValue } from "../logging/index.ts";

describe("ExecutionLogWriter", () => {
  const logDir = join(tmpdir(), `notch-log-test-${Date.now()}`);
  const logFile = join(logDir, "workflow.log");

  afterEach(async () => {
    await rm(logDir, { recursive: true, force: true });
  });

  it("redacts sensitive keys, $env secrets, and inline base64 payloads", () => {
    const sanitized = redactLogValue(
      {
        headers: {
          authorization: "Bearer secret-abc",
          "x-api-key": "key-123",
          accept: "application/json",
        },
        tokenLeak: "prefix-my-secret-env-val-suffix",
        attachment: {
          data: "binary",
          base64: "JVBERi0xLjQK...",
          size: 248910,
          mimeType: "application/pdf",
        },
      },
      ["my-secret-env-val"],
    ) as Record<string, unknown>;

    const headers = sanitized.headers as Record<string, unknown>;
    expect(headers.authorization).toBe("***REDACTED***");
    expect(headers["x-api-key"]).toBe("***REDACTED***");
    expect(headers.accept).toBe("application/json");
    expect(sanitized.tokenLeak).toBe("***REDACTED***");
    expect((sanitized.attachment as Record<string, unknown>).base64).toBe(
      "<base64: 248910 bytes>",
    );
  });

  it("appends [runId]-prefixed lines atomically and rotates on size limit", async () => {
    const writer = new ExecutionLogWriter(logFile, 0.0001, {
      API_KEY: "super-secret-value",
    });

    await writer.appendStep({
      runId: "run-1",
      nodeName: "Http",
      status: "success",
      durationMs: 12,
      itemCount: 1,
      detail: { key: "super-secret-value" },
    });

    await writer.appendStep({
      runId: "run-2",
      nodeName: "Http",
      status: "success",
      durationMs: 8,
      itemCount: 1,
      detail: { ok: true },
    });

    const content = await Bun.file(logFile).text();
    const rotatedExists = await Bun.file(`${logFile}.1`).exists();
    expect(rotatedExists).toBe(true);
    expect(content).toContain("[run-2]");
    expect(content).not.toContain("super-secret-value");
  });
});
