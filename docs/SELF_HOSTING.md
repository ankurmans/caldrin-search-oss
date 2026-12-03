# Self-hosting on Cloudflare

The open edition runs as two Workers (app and audit engine) with one D1 database, two KV namespaces and one R2 bucket, all in your account. Provider keys (DataForSEO, model providers) are saved per workspace in Settings and are never read from deployment secrets.

## 1. Create resources

```sh
pnpm exec wrangler d1 create caldrin-search
pnpm exec wrangler kv namespace create KV
pnpm exec wrangler kv namespace create OAUTH_KV
pnpm exec wrangler r2 bucket create caldrin-search-assets
```

## 2. Configure

The build reads `wrangler.byok-preview.jsonc` and `wrangler.audit.byok-preview.jsonc`. Replace both with your values:

```sh
cp wrangler.deploy.example.jsonc wrangler.byok-preview.jsonc
cp wrangler.audit.deploy.example.jsonc wrangler.audit.byok-preview.jsonc
```

Fill in every `REPLACE_` value (D1 id and name, KV ids, bucket, your hostname in `BETTER_AUTH_URL`). Keep the worker and workflow names unchanged.

## 3. Migrate, build, deploy

```sh
pnpm exec wrangler d1 migrations apply DB --config wrangler.byok-preview.jsonc --remote
pnpm build
pnpm exec wrangler deploy --config dist/caldrin_search_audit_byok_preview/wrangler.json
pnpm exec wrangler deploy --config dist/server/wrangler.json
pnpm exec wrangler secret put SECRETS_ENCRYPTION_KEY --config dist/caldrin_search_audit_byok_preview/wrangler.json
pnpm exec wrangler secret put SECRETS_ENCRYPTION_KEY --config dist/server/wrangler.json
pnpm exec wrangler secret put BETTER_AUTH_SECRET --config dist/server/wrangler.json
```

Set all three before the first request. Each value is at least 32 random characters. `BETTER_AUTH_SECRET` secures sign-ins and Google connections. `SECRETS_ENCRYPTION_KEY` seals the provider keys and connection secrets saved in the app: use a different value, give both Workers the same one, and keep a copy, because without it those have to be entered again.

To replace `SECRETS_ENCRYPTION_KEY`, on the audit engine and then the app, save the old value as `SECRETS_ENCRYPTION_KEY_PREVIOUS` and set the new one. Stored values move to the new key within minutes (log line `[secrets] re-sealed`), after which the previous key can be deleted.

## 4. First run

Open your hostname; the first visitor creates the administrator, so do this yourself before sharing the URL. Add provider keys under Settings. Optional Google Search Console, Analytics and Maps setup: `docs/SELF_HOSTING_GOOGLE_*.md`, `docs/GOOGLE_MAPS_SETUP.md`.

## Upgrading

Pull the new release, run the migrations command from step 3, build and deploy again. Migrations are forward-only; export your data before upgrading.

Earlier versions sealed saved keys with `BETTER_AUTH_SECRET`. You can keep that: leave `SECRETS_ENCRYPTION_KEY` unset and give the audit engine the same `BETTER_AUTH_SECRET` as the app. To move to a separate key, deploy the new version first, then set `SECRETS_ENCRYPTION_KEY` on the audit engine and then the app. Once the log shows the values re-sealed, the audit engine no longer needs `BETTER_AUTH_SECRET`. After that, do not go back to an earlier version: it cannot open the moved values.

## Notes

- The in-app AI chat is off. To turn it on, add `"SAM_ENABLED": "true"` under `vars` in `wrangler.byok-preview.jsonc`, then build and deploy.
- Share-image rendering may fetch emoji artwork from a public CDN when a share image contains emoji.
- Analytics is off unless you set `POSTHOG_PUBLIC_KEY` and `POSTHOG_HOST` yourself.
