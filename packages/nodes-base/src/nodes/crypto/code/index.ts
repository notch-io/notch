/**
 * `crypto` action node — hashing, HMAC signing, and UUID generation via `Bun.CryptoHasher`.
 *
 * @module @notch/nodes-base/crypto
 */

import type { INodeExecutionData, INodeType } from "@notch/workflow";

const cryptoNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const out: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx]!;
      const action = this.getNodeParameter<string>("action", idx, "hash");
      const algorithm = this.getNodeParameter<"sha256" | "sha512">(
        "algorithm",
        idx,
        "sha256",
      );
      const encoding = this.getNodeParameter<"hex" | "base64">(
        "encoding",
        idx,
        "hex",
      );
      const destinationField = this.getNodeParameter<string>(
        "destinationField",
        idx,
        "hash",
      );

      let resultValue: string;
      if (action === "uuid") {
        resultValue = crypto.randomUUID();
      } else {
        const value = this.getNodeParameter<string>("value", idx, "");
        if (action === "hmac") {
          const secret = this.getNodeParameter<string>("secret", idx, "");
          const hasher = new Bun.CryptoHasher(algorithm, secret);
          hasher.update(value);
          resultValue = hasher.digest(encoding);
        } else {
          const hasher = new Bun.CryptoHasher(algorithm);
          hasher.update(value);
          resultValue = hasher.digest(encoding);
        }
      }

      out.push({
        json: {
          ...item.json,
          [destinationField]: resultValue,
        },
        pairedItem: { item: idx },
      });
    }

    return [out];
  },
};

export default cryptoNode;
