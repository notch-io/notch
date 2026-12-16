/**
 * `files` action node — reads and writes local files as JSON, text, or inline `IBinaryJson`.
 *
 * @module @notch/nodes-base/files
 */

import { appendFile, mkdir } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import type {
  IBinaryJson,
  INodeExecutionData,
  INodeType,
  JsonObject,
  JsonValue,
} from "@notch/workflow";

const filesNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const out: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const operation = this.getNodeParameter<string>("operation", idx, "read");
      const filePath = this.getNodeParameter<string>("filePath", idx);
      const format = this.getNodeParameter<string>("format", idx, "auto");
      const append = this.getNodeParameter<boolean>("append", idx, false);

      if (!isAbsolute(filePath)) {
        throw new Error(`files: filePath must be absolute: "${filePath}"`);
      }

      if (operation === "write") {
        const rawData = this.getNodeParameter<JsonValue>("data", idx, "");
        await mkdir(dirname(filePath), { recursive: true });

        let payload: string | Uint8Array;
        if (isBinaryJson(rawData)) {
          payload = this.fromBinaryJson(rawData);
        } else if (typeof rawData === "string") {
          payload = rawData;
        } else {
          payload = JSON.stringify(rawData, null, 2);
        }

        if (append) {
          await appendFile(filePath, payload);
        } else {
          await Bun.write(filePath, payload);
        }

        out.push({
          json: {
            filePath,
            written: true,
            bytes:
              typeof payload === "string"
                ? Buffer.byteLength(payload)
                : payload.byteLength,
          },
          pairedItem: { item: idx },
        });
        continue;
      }

      const file = Bun.file(filePath);
      if (!(await file.exists())) {
        throw new Error(`files: file not found: "${filePath}"`);
      }

      const isJsonExt = filePath.toLowerCase().endsWith(".json");
      const useBinary = format === "binary";
      const useJson = format === "json" || (format === "auto" && isJsonExt);

      let resultJson: JsonObject;
      if (useBinary) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const binary = this.toBinaryJson(
          bytes,
          file.type || "application/octet-stream",
          basename(filePath),
        );
        resultJson = {
          filePath,
          size: bytes.byteLength,
          binary: binary as unknown as JsonValue,
        };
      } else if (useJson) {
        const parsed = (await file.json()) as JsonValue;
        resultJson = { filePath, size: file.size, data: parsed };
      } else {
        const content = await file.text();
        resultJson = { filePath, size: file.size, content };
      }

      out.push({
        json: resultJson,
        pairedItem: { item: idx },
      });
    }

    return [out];
  },
};

function isBinaryJson(value: unknown): value is IBinaryJson {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { data?: unknown }).data === "binary" &&
    typeof (value as { base64?: unknown }).base64 === "string"
  );
}

export default filesNode;
