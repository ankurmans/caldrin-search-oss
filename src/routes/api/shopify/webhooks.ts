import { createFileRoute } from "@tanstack/react-router";
import { handleShopifyWebhook } from "@/server/features/content/services/shopifyWebhooks";
import { readBodyCapped } from "@/server/lib/audit/html-response";

// Far above any real event; it only stops an anonymous sender filling memory.
const MAX_BODY_BYTES = 2 * 1024 * 1024;

// Shopify's mandatory webhooks: app/uninstalled and the privacy topics. The
// signature is checked over the raw body, so nothing here reads it as JSON.
async function handle(request: Request) {
  const rawBody = await readBodyCapped(request, MAX_BODY_BYTES);
  if (rawBody === null) return new Response(null, { status: 413 });
  const result = await handleShopifyWebhook({
    rawBody,
    hmac: request.headers.get("x-shopify-hmac-sha256"),
    topic: request.headers.get("x-shopify-topic"),
    shopDomain: request.headers.get("x-shopify-shop-domain"),
  });
  return new Response(null, { status: result.status });
}

export const Route = createFileRoute("/api/shopify/webhooks")({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handle(request),
    },
  },
});
