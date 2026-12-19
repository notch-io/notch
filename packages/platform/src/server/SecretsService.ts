/**
 * Secret listing (masked by default), explicit single-key reveal, and atomic
 * `0o600` persistence for `~/.notch/secrets.yaml`.
 *
 * @module @notch/platform/server
 */

import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { atomicWrite } from "@notch/core";
import { isPlainObject, type JsonValue } from "@notch/workflow";
import type {
  IRevealSecretResponse,
  ISecretEntrySummary,
  ISecretsListResponse,
} from "../types/index.ts";

const validKeyPattern = /^[A-Za-z0-9_.-]+$/;

/**
 * Lists all `service.key` pairs from secrets without returning raw secret values.
 */
export function listMaskedSecrets(
  secretsPath: string,
  secrets: Record<string, JsonValue>,
): ISecretsListResponse {
  const entries: ISecretEntrySummary[] = [];

  for (const [service, value] of Object.entries(secrets).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (isPlainObject(value)) {
      for (const [key, secretVal] of Object.entries(value).sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        const hasValue =
          typeof secretVal === "string"
            ? secretVal.length > 0
            : secretVal !== null && secretVal !== undefined;
        entries.push({
          service,
          key,
          hasValue,
          reference: `={{ $secrets.${service}.${key} }}`,
        });
      }
    }
  }

  return { path: secretsPath, entries };
}

/**
 * Reveals a single explicit `(service, key)` value on demand.
 */
export function revealSecretValue(
  secrets: Record<string, JsonValue>,
  service: string,
  key: string,
): IRevealSecretResponse {
  const group = secrets[service];
  if (!isPlainObject(group) || !(key in group)) {
    return {
      ok: false,
      service,
      key,
      error: `Secret "${service}.${key}" not found`,
    };
  }
  const value = group[key];
  return {
    ok: true,
    service,
    key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  };
}

/**
 * Validates and atomically writes `secrets.yaml` with restrictive `0o600` permissions.
 */
export async function saveSecretsMap(
  secretsPath: string,
  input: Record<string, Record<string, string>>,
): Promise<void> {
  if (!isPlainObject(input)) {
    throw new Error("Secrets payload must be a nested object mapping");
  }

  const normalized: Record<string, Record<string, string>> = {};
  for (const [service, entries] of Object.entries(input).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const cleanService = service.trim();
    if (!validKeyPattern.test(cleanService)) {
      throw new Error(`Invalid secret service name: "${service}"`);
    }
    if (!isPlainObject(entries)) {
      throw new Error(`Secret group "${cleanService}" must be an object`);
    }
    const cleanGroup: Record<string, string> = {};
    for (const [key, val] of Object.entries(entries).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const cleanKey = key.trim();
      if (!validKeyPattern.test(cleanKey)) {
        throw new Error(`Invalid secret key name: "${cleanService}.${key}"`);
      }
      if (typeof val !== "string") {
        throw new Error(
          `Secret value for "${cleanService}.${cleanKey}" must be a string`,
        );
      }
      cleanGroup[cleanKey] = val;
    }
    if (Object.keys(cleanGroup).length > 0) {
      normalized[cleanService] = cleanGroup;
    }
  }

  await mkdir(dirname(secretsPath), { recursive: true, mode: 0o700 });
  const yamlText =
    Object.keys(normalized).length === 0
      ? "{}\n"
      : `${Bun.YAML.stringify(normalized, null, 2).trimEnd()}\n`;
  await atomicWrite(secretsPath, yamlText, { mode: 0o600 });
}
