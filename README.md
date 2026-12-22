# WikiHelper approval console

The current stage provides a browser tool selector at `/` with separate forms for approval-gated page refresh requests, complaints, and direct messages to the admin. Refresh requests use `POST /request`; complaints use `POST /complaint` and include a title, description, and optional affected page URLs. Complaints and messages are delivered to the admin through Telegram without changing wiki pages. D1 persistence, shared per-IP request limits, Telegram notifications, an authenticated Telegram webhook, and a MediaWiki purge runner are included. The webhook supports `/start`, `/help`, and `/requests`. Accept & start launches that approved job immediately in the background; D1 keeps its progress durable, and Cron resumes unfinished work.

## Configure

1. Install dependencies with `npm install`.
2. Create a D1 database for production with `npx wrangler d1 create wikihelper-db`. Replace the placeholder `database_id` in `wrangler.toml` with the returned ID. This is a remote resource-creation command; it has not been run.
3. Configure `WIKI_API_URL`, `USER_AGENT`, `ADMIN_TELEGRAM_ID`, `MAX_SUBMISSIONS_PER_HOUR`, `BATCH_DELAY_MS`, `TURNSTILE_SITE_KEY`, and `TURNSTILE_HOSTNAMES` in `[vars]` in `wrangler.toml`. Production `TURNSTILE_HOSTNAMES` must contain only the production hostname(s), never `localhost` or `127.0.0.1`.
4. For local development, copy `.dev.vars.example` to `.dev.vars` and set the Telegram bot secrets, `TURNSTILE_SECRET`, and `REQUESTER_HASH_SECRET`. Keep `.dev.vars` private and uncommitted. The local `TURNSTILE_HOSTNAMES` value overrides the production list in Wrangler and allows `localhost` and `127.0.0.1`.
5. Generate a random 32-byte value and set it as `REQUESTER_HASH_SECRET` in `.dev.vars` locally and as a Wrangler secret in production. For PowerShell, generate one with:

   ```powershell
   $bytes = New-Object byte[] 32
   [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
   [Convert]::ToHexString($bytes)
   ```

   Copy the generated value into `.dev.vars`; for production, run `npx wrangler secret put REQUESTER_HASH_SECRET` and enter it at the prompt. Do not commit or share the value.
6. Apply the D1 migrations locally with `npm run db:init:local`. To apply them to a production database after creating it, run `npx wrangler d1 migrations apply wikihelper-db --remote`. Migration `0003` redacts older unkeyed IP hashes and resets old rate-limit counters.

## Run locally

```powershell
npm run dev
```

Open `http://localhost:8787/` for the tool selector. Refresh requests, complaints, and admin messages have separate forms and API endpoints. Each submission shows an inline confirmation; refresh confirmations include the request ID. Approval and job progress are reported through Telegram.

All public forms require a Turnstile check, verified server-side for the matching action and hostname before rate limiting or processing. Turnstile is available on Cloudflare's Free plan. For local testing, add `TURNSTILE_SECRET=<widget secret>` and `TURNSTILE_HOSTNAMES=localhost,127.0.0.1` to `.dev.vars`. The widget must also allow both local hostnames in its Cloudflare Dashboard configuration. Do not put a Cloudflare API token in `.dev.vars`; only the widget secret belongs there.

`WIKI_API_URL` is currently configured for the local wiki at `http://localhost:8080/api.php`. This works only while the Worker runs locally with `wrangler dev`; a deployed Worker cannot reach your PC's `localhost`. For deployment, use an HTTPS MediaWiki API URL reachable from Cloudflare.

### Test MediaWiki without Telegram

The read-only preview endpoint logs in and fetches at most 50 category members or template transclusions. It does not purge or edit pages. Use it to verify the API URL, bot login, and Worker-to-wiki network access:

```powershell
$secrets = @{}
Get-Content .dev.vars | ForEach-Object {
  if ($_ -match '^\s*([^#=]+)=(.*)$') { $secrets[$matches[1]] = $matches[2] }
}
$body = @{ type = 'category'; target = 'Characters' } | ConvertTo-Json
$previewUrl = "http://localhost:8787/mediawiki/preview/$($secrets['TELEGRAM_WEBHOOK_SECRET'])"
Invoke-RestMethod -Method Post -Uri $previewUrl `
  -Headers @{ 'X-Telegram-Bot-Api-Secret-Token' = $secrets['TELEGRAM_SECRET_TOKEN'] } `
  -ContentType 'application/json' -Body $body
```

The endpoint requires both webhook secrets and accepts only `category` or `template` plus a target. Do not share the URL or command output if it contains the secret path.

### Run or resume jobs locally

Accepting a **new** request starts its first bounded run immediately. Use Wrangler's local scheduled endpoint to process remaining batches, retry a deferred job, or start a request that was already queued before immediate starts were added:

```powershell
Invoke-RestMethod -Method Post -Uri 'http://localhost:8787/cdn-cgi/local/scheduled?format=json'
```

The deployed Cron runs every minute. Each invocation processes one job and at most three purge batches, persists continuation and page counts to D1, and updates the Telegram message with progress. Batch size is 50 titles, or 500 when the bot has `apihighlimits`; `BATCH_DELAY_MS` controls spacing between batches (default 500 ms). MediaWiki `maxlag`, `Retry-After`, and API warnings defer or slow later calls. The old accepted `Characters` test request is deliberately not queued.

To receive real Telegram updates during local development, expose port `8787` through a temporary HTTPS tunnel you control. Set the webhook URL to that public HTTPS URL with `/telegram/<TELEGRAM_WEBHOOK_SECRET>` appended, and provide `TELEGRAM_SECRET_TOKEN` as Telegram's `secret_token`. For a deployed Worker, the corresponding setup command is:

```powershell
curl.exe --request POST `
  --url "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" `
  --data-urlencode "url=https://<PUBLIC_WORKER_HOST>/telegram/<TELEGRAM_WEBHOOK_SECRET>" `
  --data-urlencode "secret_token=<TELEGRAM_SECRET_TOKEN>" `
  --data-urlencode 'allowed_updates=["message","callback_query"]'
```

Replace each placeholder locally; never commit real values or paste them into chat. Registering a webhook changes the bot's Telegram configuration. This command has not been run.
`allowed_updates` is explicit because Telegram otherwise keeps the webhook's previous update filter, which may exclude callback queries.

In the admin's private chat with the bot, `/start` and `/help` show usage. `/requests` lists the 12 most recent pending requests per page, with `/requests 2` for the next page. **Accept & start** approves and begins the job; Reject marks it `rejected`. Jobs only purge pages with forced link updates; they never edit page text.

Alternatively, submit a request from PowerShell (this sends a Telegram message when a valid bot token is configured):

```powershell
curl.exe -X POST http://localhost:8787/request `
  -H "Content-Type: application/json" `
  -d '{"type":"category","target":"Example"}'
```

The refresh endpoint accepts `type` values `category` or `template`, a target of up to 200 characters after removing repeated matching namespace prefixes, and an optional note up to 500 characters. Refresh requests, complaints, and direct messages share the `MAX_SUBMISSIONS_PER_HOUR` limit per IP hash; it is currently set to `100` in `wrangler.toml`. Change that non-secret value to a positive integer and restart local dev or redeploy to apply it. New IP pseudonyms use HMAC-SHA-256 with `REQUESTER_HASH_SECRET`, so a D1-only leak cannot be used to cheaply guess IP addresses. The secret must be at least 32 characters and should be generated randomly. Do not rotate it casually: doing so resets existing rate-limit buckets. Migration `0003` replaces legacy unsalted hashes in existing requests with a non-linkable marker and deletes old rate-limit hashes. Complaints accept a title up to 120 characters, a description up to 2,000 characters, and up to 5 HTTP or HTTPS URLs; messages accept plain text up to 2,000 characters. Both are forwarded to the admin on Telegram and do not queue or execute wiki actions. The refresh endpoint also caps pending requests at 100 and rejects duplicate pending targets.

## Secrets and deployment

Production secrets are set with Wrangler, not committed to source:

```text
npx wrangler secret put BOT_USERNAME
npx wrangler secret put BOT_PASSWORD
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put TELEGRAM_SECRET_TOKEN
npx wrangler secret put REQUESTER_HASH_SECRET
npx wrangler secret put TURNSTILE_SECRET
```

`wrangler secret put` changes the deployed Worker version. Do not run these commands until you are ready to configure production secrets. After the remote D1 database, vars, and secrets are configured, deploy with `npm run deploy`.
