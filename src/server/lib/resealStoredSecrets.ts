import { eq, notLike } from "drizzle-orm";
import { db } from "@/db";
import {
  aiCrawlerCloudflare,
  alertDestinations,
  attributionConnectors,
  shopifyConnections,
  workspaceCredentials,
} from "@/db/schema";
import {
  currentSealPrefix,
  openSecret,
  sealSecret,
} from "@/server/lib/secret-box";

const PER_RUN = 200;

// Every sealed column. Each write matches the value that was read, so a secret
// saved in the meantime is never overwritten.
const sealedColumns = (current: string) => [
  {
    find: () =>
      db
        .select({ sealed: workspaceCredentials.apiKeyEncrypted })
        .from(workspaceCredentials)
        .where(notLike(workspaceCredentials.apiKeyEncrypted, current)),
    replace: (from: string, to: string) =>
      db
        .update(workspaceCredentials)
        .set({ apiKeyEncrypted: to })
        .where(eq(workspaceCredentials.apiKeyEncrypted, from)),
  },
  {
    find: () =>
      db
        .select({ sealed: aiCrawlerCloudflare.sealedToken })
        .from(aiCrawlerCloudflare)
        .where(notLike(aiCrawlerCloudflare.sealedToken, current)),
    replace: (from: string, to: string) =>
      db
        .update(aiCrawlerCloudflare)
        .set({ sealedToken: to })
        .where(eq(aiCrawlerCloudflare.sealedToken, from)),
  },
  {
    find: () =>
      db
        .select({ sealed: attributionConnectors.sealedSecret })
        .from(attributionConnectors)
        .where(notLike(attributionConnectors.sealedSecret, current)),
    replace: (from: string, to: string) =>
      db
        .update(attributionConnectors)
        .set({ sealedSecret: to })
        .where(eq(attributionConnectors.sealedSecret, from)),
  },
  {
    find: () =>
      db
        .select({ sealed: shopifyConnections.sealedAccessToken })
        .from(shopifyConnections)
        .where(notLike(shopifyConnections.sealedAccessToken, current)),
    replace: (from: string, to: string) =>
      db
        .update(shopifyConnections)
        .set({ sealedAccessToken: to })
        .where(eq(shopifyConnections.sealedAccessToken, from)),
  },
  {
    find: () =>
      db
        .select({ sealed: shopifyConnections.sealedRefreshToken })
        .from(shopifyConnections)
        .where(notLike(shopifyConnections.sealedRefreshToken, current)),
    replace: (from: string, to: string) =>
      db
        .update(shopifyConnections)
        .set({ sealedRefreshToken: to })
        .where(eq(shopifyConnections.sealedRefreshToken, from)),
  },
  {
    find: () =>
      db
        .select({ sealed: alertDestinations.slackWebhookSealed })
        .from(alertDestinations)
        .where(notLike(alertDestinations.slackWebhookSealed, current)),
    replace: (from: string, to: string) =>
      db
        .update(alertDestinations)
        .set({ slackWebhookSealed: to })
        .where(eq(alertDestinations.slackWebhookSealed, from)),
  },
];

/**
 * Moves stored secrets to the current encryption key: those saved before
 * SECRETS_ENCRYPTION_KEY existed and those under the previous key. A value no
 * available key can open is left as it is.
 */
export async function resealStoredSecrets() {
  const prefix = await currentSealPrefix();
  if (!prefix) return;
  let moved = 0;
  let unreadable = 0;
  for (const column of sealedColumns(`${prefix}%`)) {
    let inColumn = 0;
    for (const { sealed } of await column.find()) {
      if (inColumn >= PER_RUN) break;
      if (!sealed) continue;
      const plain = await openSecret(sealed);
      if (plain === null) {
        unreadable += 1;
        continue;
      }
      await column.replace(sealed, await sealSecret(plain));
      inColumn += 1;
    }
    moved += inColumn;
  }
  if (moved || unreadable)
    console.log("[secrets] re-sealed", JSON.stringify({ moved, unreadable }));
}
