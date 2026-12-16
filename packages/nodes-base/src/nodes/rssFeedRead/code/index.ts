/**
 * `rssFeedRead` action node — fetches and parses RSS 2.0 and Atom feeds with
 * zero external XML dependencies.
 *
 * @module @notch/nodes-base/rssFeedRead
 */

import type { INodeExecutionData, INodeType } from "@notch/workflow";

const rssFeedReadNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const out: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const url = this.getNodeParameter<string>("url", idx);
      const limit = this.getNodeParameter<number>("limit", idx, 20);
      const timeoutMs = this.getNodeParameter<number>("timeoutMs", idx, 15000);

      const response = await fetch(url, {
        signal: AbortSignal.any([
          this.getAbortSignal(),
          AbortSignal.timeout(timeoutMs),
        ]),
      });

      if (!response.ok) {
        const err = new Error(
          `RSS fetch failed (${response.status}) for ${url}`,
        ) as Error & { code?: number; transient?: boolean };
        err.code = response.status;
        err.transient = response.status === 429 || response.status >= 500;
        throw err;
      }

      const xml = await response.text();
      const entries = parseFeedEntries(xml).slice(0, Math.max(0, limit));

      for (const entry of entries) {
        out.push({
          json: entry,
          pairedItem: { item: idx },
        });
      }
    }

    return [out];
  },
};

function parseFeedEntries(xml: string): Array<{
  title: string;
  link: string;
  pubDate: string;
  description: string;
}> {
  const blocks = [
    ...xml.matchAll(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi),
  ];

  return blocks.map((match) => {
    const block = match[1] ?? "";
    const title = extractTagText(block, "title");
    const link = extractLink(block);
    const pubDate =
      extractTagText(block, "pubDate") ||
      extractTagText(block, "updated") ||
      extractTagText(block, "published");
    const description =
      extractTagText(block, "description") ||
      extractTagText(block, "summary") ||
      extractTagText(block, "content");

    return { title, link, pubDate, description };
  });
}

function extractTagText(block: string, tag: string): string {
  const regex = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const match = regex.exec(block);
  if (!match) {
    return "";
  }
  const raw = match[1] ?? "";
  return raw
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, "$1")
    .replace(/<[^>]+>/g, "")
    .trim();
}

function extractLink(block: string): string {
  const textLink = extractTagText(block, "link");
  if (textLink) {
    return textLink;
  }
  const atomMatch = /<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(block);
  return atomMatch?.[1]?.trim() ?? "";
}

export default rssFeedReadNode;
