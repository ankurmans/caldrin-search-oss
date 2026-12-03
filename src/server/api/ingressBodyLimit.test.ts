import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { handleShopifyWebhook } from "@/server/features/content/services/shopifyWebhooks";
import { Route as shopifyRoute } from "@/routes/api/shopify/webhooks";
import { handleAttributionCollect } from "./attributionCollect";
import { handleAttributionWebhook } from "./attributionWebhook";
import { handleCrawlerEvent } from "./crawlerEvents";
import { handleCrawlerLog } from "./crawlerLogs";

vi.mock("@/server/features/ai-crawlers/services/aiCrawlerIngest", () => ({
  recordCrawlerHit: vi.fn(),
  recordCrawlerLog: vi.fn(),
}));
vi.mock("@/server/features/attribution/services/attributionKeys", () => ({
  authenticateAttributionKey: vi.fn(),
}));
vi.mock("@/server/features/attribution/services/attributionApiIngest", () => ({
  ingestBrowserEvents: vi.fn(),
}));
vi.mock("@/server/features/attribution/services/attributionConnectors", () => ({
  handlePolarDelivery: vi.fn(),
  handleStripeDelivery: vi.fn(),
}));
vi.mock("@/server/features/content/services/shopifyWebhooks", () => ({
  handleShopifyWebhook: vi.fn(async () => ({ status: 200 })),
}));

const CHUNK = 64 * 1024;
const SENT = 8 * 1024 * 1024;

const post = (body: ReadableStream | string, type = "application/json") => {
  const init = {
    method: "POST",
    headers: { authorization: "Bearer key", "content-type": type },
    body,
    duplex: "half",
  };
  return new Request("https://search.test/", init);
};

/** An 8 MB body with no Content-Length, counting how much of it gets read. */
function endless() {
  const read = { bytes: 0 };
  const stream = new ReadableStream({
    pull(controller) {
      if (read.bytes >= SENT) return controller.close();
      read.bytes += CHUNK;
      controller.enqueue(new Uint8Array(CHUNK).fill(97));
    },
  });
  return { read, stream };
}

const routePost = (route: { options: unknown }) =>
  z
    .object({
      server: z.object({
        handlers: z.object({
          POST: z.custom<(input: { request: Request }) => Promise<Response>>(),
        }),
      }),
    })
    .parse(route.options).server.handlers.POST;

describe("public ingestion routes", () => {
  it.each<[string, (request: Request) => Promise<Response>]>([
    ["crawler events", handleCrawlerEvent],
    ["crawler logs", handleCrawlerLog],
    ["attribution collect", handleAttributionCollect],
    ["attribution webhooks", (r) => handleAttributionWebhook(r, "stripe", "c")],
    ["Shopify webhooks", (request) => routePost(shopifyRoute)({ request })],
  ])("%s stop reading an oversized body", async (_, handle) => {
    const { read, stream } = endless();

    const response = await handle(post(stream));

    expect(response.status).toBe(413);
    expect(read.bytes).toBeLessThan(SENT / 2);
  });

  it("hands a webhook's body to the signature check exactly as sent", async () => {
    const rawBody = '{ "name": "Café ☕" }\n';

    await routePost(shopifyRoute)({ request: post(rawBody) });

    expect(handleShopifyWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ rawBody }),
    );
  });
});
