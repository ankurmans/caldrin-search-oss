import { z } from "zod";
import { ContentRepository } from "../repositories/ContentRepository";
import {
  normalizeShopDomain,
  verifyWebhookHmac,
} from "../shopify/shopifyOAuth";
import { getShopifyAppCredentials } from "./shopifyConnection";

type WebhookResult = { status: 200 | 400 | 401 | 503 };

// shop/redact names the store as shop_domain; app/uninstalled sends the shop
// record, which carries myshopify_domain.
const shopBodySchema = z.object({
  myshopify_domain: z.string().optional(),
  shop_domain: z.string().optional(),
});

// The signature covers the body only, so the shop header counts only when the
// signed body names the same store.
function bodyNamesShop(rawBody: string, shop: string) {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return false;
  }
  const body = shopBodySchema.safeParse(json);
  return (
    body.success &&
    [body.data.myshopify_domain, body.data.shop_domain].includes(shop)
  );
}

// Shopify requires these topics from every app. This app stores no customer
// data, so the customer topics only acknowledge. Uninstall and shop erasure
// drop the stored tokens: the drafts and history stay, the store is no longer
// reachable.
export async function handleShopifyWebhook(input: {
  rawBody: string;
  hmac: string | null;
  topic: string | null;
  shopDomain: string | null;
}): Promise<WebhookResult> {
  const credentials = await getShopifyAppCredentials();
  if (!credentials) return { status: 503 };
  if (
    !(await verifyWebhookHmac(
      input.rawBody,
      input.hmac,
      credentials.clientSecret,
    ))
  )
    return { status: 401 };
  if (input.topic === "app/uninstalled" || input.topic === "shop/redact") {
    let shop: string;
    try {
      shop = normalizeShopDomain(input.shopDomain ?? "");
    } catch {
      return { status: 400 };
    }
    if (!bodyNamesShop(input.rawBody, shop)) return { status: 400 };
    await ContentRepository.deleteLiveConnectionsForShop(shop);
  }
  return { status: 200 };
}
