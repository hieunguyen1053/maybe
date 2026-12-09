# Deploy iFinance to production

The production Worker serves `https://ifinance.logitropic.com` and `https://ifinance.logitropic.com/mcp`.

## Prepare Cloudflare

Run from the repository root after `npm ci`. Verify that Wrangler is authenticated to the account that owns the `logitropic.com` zone and check that the hostname is available under **Workers & Pages → Domains & Routes** and **DNS**.

```sh
npx wrangler whoami
npx wrangler d1 create ifinance-production
npx wrangler queues create ifinance-production-jobs
npx wrangler queues create ifinance-production-jobs-dead
npx wrangler secrets-store store create ifinance-production --remote
```

On a retry, reuse resources already created for this release. Export the production database ID as `IFINANCE_D1_ID` and the Secrets Store ID as `IFINANCE_SECRET_STORE_ID`. Store a newly generated random encryption key at the Wrangler prompt. Keep the key in Secrets Store for subsequent deploys.

```sh
npx wrangler secrets-store secret create "$IFINANCE_SECRET_STORE_ID" \
  --name ifinance-production-api-key-encryption --scopes workers --remote
node bin/production-config.mjs
npm run build:assets
```

Optionally set `IFINANCE_OPENAI_SECRET` to the name of a Workers-scoped OpenAI secret in the same store before generating the config.

## First deployment from the local mirror

Pause writes to the local mirror and let active jobs finish. `IFINANCE_TRANSFER_DIR` must point to a new private directory outside the repository. The preparation script leaves the source database intact and saves its backup, the migrated and sanitized SQL export, and comparison totals in that directory. Keep access to that directory restricted.

```sh
python3 bin/prepare-production-d1.py "$IFINANCE_TRANSFER_DIR"
npx wrangler d1 execute DB --config .wrangler/production.json --remote \
  --command "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name<>'_cf_KV'"
```

Only proceed with the SQL import when the target has no application tables. This initial import includes the schema and migration history. Subsequent releases use `wrangler d1 migrations apply DB --config .wrangler/production.json --remote`.

```sh
npx wrangler d1 execute DB --config .wrangler/production.json --remote \
  --file "$IFINANCE_TRANSFER_DIR/production.sql"
python3 bin/prepare-production-d1.py "$IFINANCE_TRANSFER_DIR" \
  --verify-config .wrangler/production.json
npx wrangler deploy --config .wrangler/production.json
```

If the import or comparison fails, stop before deploy. Inspect the remote database and keep the original backup. The deploy attaches the custom domain and disables the Worker’s default and preview URLs.

## Verify the release

Check HTTPS and `/up`, sign in with the migrated user, and compare account balances with the mirror. Users must create new production API keys and reconnect OAuth clients as needed. Verify that `/mcp` returns HTTP 401 without an API key. Using an authenticated MCP client, verify that a read-only key lists `list_transactions` and a write key lists `delete_transaction` with `destructiveHint: true`.

Use a separate test database for write smoke tests. Check Worker and queue logs for unexpected failures after the domain goes live.
