/**
 * Inline `IBinaryJson` encoding/decoding helpers with `maxBinaryBytes` guardrails.
 *
 * @module @notch/core/context
 */

import type { IBinaryJson } from "@notch/workflow";

/** Default inline binary size cap (10 MB). */
export const defaultMaxBinaryBytes = 10 * 1024 * 1024;

/**
 * Encodes raw bytes into a standardized inline `IBinaryJson` payload,
 * enforcing `maxBinaryBytes` to prevent memory spikes.
 *
 * @param bytes - Raw binary payload.
 * @param mimeType - MIME content type.
 * @param fileName - Optional original file name.
 * @param maxBinaryBytes - Maximum allowed byte length (defaults to 10 MB).
 * @returns Standardized `IBinaryJson` object.
 */
export function toBinaryJson(
  bytes: Uint8Array,
  mimeType: string,
  fileName?: string,
  maxBinaryBytes: number = defaultMaxBinaryBytes,
): IBinaryJson {
  if (bytes.byteLength > maxBinaryBytes) {
    throw new Error(
      `Binary payload (${bytes.byteLength} bytes) exceeds maxBinaryBytes (${maxBinaryBytes})`,
    );
  }

  const base64 = Buffer.from(bytes).toString("base64");
  const result: IBinaryJson = {
    data: "binary",
    base64,
    size: bytes.byteLength,
    mimeType,
  };
  if (fileName !== undefined) {
    result.fileName = fileName;
  }
  return result;
}

/**
 * Decodes an inline `IBinaryJson` object back into a `Uint8Array`.
 *
 * @param binary - Standardized `IBinaryJson` object.
 * @returns Decoded `Uint8Array`.
 */
export function fromBinaryJson(binary: IBinaryJson): Uint8Array {
  if (binary.data !== "binary" || typeof binary.base64 !== "string") {
    throw new Error("Invalid IBinaryJson payload");
  }
  return new Uint8Array(Buffer.from(binary.base64, "base64"));
}
