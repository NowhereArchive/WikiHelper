import { Hono } from "hono";
import { processQueuedJob, processScheduledJobs } from "./job-runner";
import { MediaWikiApiError, MediaWikiClient } from "./mediawiki";
import { homePage } from "./page";
import {
  handleTelegramUpdate,
  sendAdminMessage,
  sendComplaintNotification,
  sendRequestNotification,
} from "./telegram";
import type { AppBindings, ComplaintInput, NewRequestInput, WikiRequest } from "./types";

const app = new Hono<{ Bindings: AppBindings }>();

const MAX_TARGET_LENGTH = 200;
const MAX_NOTE_LENGTH = 500;
const MAX_MESSAGE_LENGTH = 2000;
const MAX_COMPLAINT_TITLE_LENGTH = 120;
const MAX_COMPLAINT_URLS_LENGTH = 1500;
const MAX_COMPLAINT_URLS = 5;
const MAX_COMPLAINT_URL_LENGTH = 500;
const MAX_PENDING_REQUESTS = 20;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const TURNSTILE_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

type TurnstileResult = {
  success?: unknown;
  action?: unknown;
  hostname?: unknown;
};

function getHourlySubmissionLimit(env: AppBindings): number | null {
  const limit = Number(env.MAX_SUBMISSIONS_PER_HOUR);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : null;
}

function parseRequestInput(value: unknown): NewRequestInput | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  if (!("type" in value) || !("target" in value)) {
    return null;
  }

  const type = value.type;
  if (type !== "category" && type !== "template") {
    return null;
  }

  if (typeof value.target !== "string") {
    return null;
  }

  const rawTarget = value.target.trim();
  if (rawTarget.length === 0 || rawTarget.length > 500 || /[\u0000-\u001f\u007f]/.test(rawTarget)) {
    return null;
  }

  const namespace = type === "category" ? "Category" : "Template";
  const target = rawTarget.replace(new RegExp(`^(?:${namespace}\\s*:\\s*)+`, "i"), "").trim();
  if (target.length === 0 || target.length > MAX_TARGET_LENGTH) {
    return null;
  }

  let note: string | null = null;
  if ("note" in value && value.note !== undefined && value.note !== null) {
    if (typeof value.note !== "string" || value.note.length > MAX_NOTE_LENGTH) {
      return null;
    }

    note = value.note.trim() || null;
  }

  return { type, target, note };
}

async function hashRequesterIp(ip: string, secret: string): Promise<string | null> {
  if (secret.length < 32) {
    return null;
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(ip));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `hmac-v1:${hex}`;
}

async function consumeRequesterRateLimit(
  env: AppBindings,
  requesterHash: string,
  nowMs: number,
): Promise<number | null> {
  const rateLimit = await env.DB.prepare(
    `INSERT INTO request_rate_limits (requester_hash, window_started_at, request_count)
     VALUES (?, ?, 1)
     ON CONFLICT (requester_hash) DO UPDATE SET
       request_count = CASE
         WHEN excluded.window_started_at - request_rate_limits.window_started_at >= ? THEN 1
         ELSE request_rate_limits.request_count + 1
       END,
       window_started_at = CASE
         WHEN excluded.window_started_at - request_rate_limits.window_started_at >= ? THEN excluded.window_started_at
         ELSE request_rate_limits.window_started_at
       END
     RETURNING request_count`,
  )
    .bind(requesterHash, nowMs, RATE_LIMIT_WINDOW_MS, RATE_LIMIT_WINDOW_MS)
    .first<{ request_count: number }>();
  return rateLimit?.request_count ?? null;
}

function parseAdminMessage(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !("message" in value)) {
    return null;
  }
  if (
    typeof value.message !== "string" ||
    value.message.length > MAX_MESSAGE_LENGTH ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.message)
  ) {
    return null;
  }

  const message = value.message.trim();
  return message.length > 0 ? message : null;
}

function parseComplaintInput(value: unknown): ComplaintInput | null {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("title" in value) ||
    !("description" in value)
  ) {
    return null;
  }

  if (
    typeof value.title !== "string" ||
    value.title.length > MAX_COMPLAINT_TITLE_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(value.title) ||
    typeof value.description !== "string" ||
    value.description.length > MAX_MESSAGE_LENGTH ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.description)
  ) {
    return null;
  }

  const title = value.title.trim();
  const description = value.description.trim();
  if (!title || !description) {
    return null;
  }

  let rawAffectedUrls = "";
  if ("affectedUrls" in value && value.affectedUrls !== undefined && value.affectedUrls !== null) {
    if (
      typeof value.affectedUrls !== "string" ||
      value.affectedUrls.length > MAX_COMPLAINT_URLS_LENGTH
    ) {
      return null;
    }
    rawAffectedUrls = value.affectedUrls;
  }

  const affectedUrls = rawAffectedUrls
    .split(/\r\n?|\n/)
    .map((url) => url.trim())
    .filter(Boolean);
  if (affectedUrls.length > MAX_COMPLAINT_URLS) {
    return null;
  }

  for (const url of affectedUrls) {
    if (url.length > MAX_COMPLAINT_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(url)) {
      return null;
    }

    try {
      const parsedUrl = new URL(url);
      if (
        (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") ||
        parsedUrl.username !== "" ||
        parsedUrl.password !== ""
      ) {
        return null;
      }
    } catch {
      return null;
    }
  }

  return { title, description, affectedUrls };
}

function parseTurnstileToken(value: unknown): string | null {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("turnstileToken" in value) ||
    typeof value.turnstileToken !== "string" ||
    value.turnstileToken.length === 0 ||
    value.turnstileToken.length > 2048
  ) {
    return null;
  }

  return value.turnstileToken;
}

async function verifyTurnstile(
  env: AppBindings,
  token: string | null,
  expectedAction: string,
): Promise<boolean> {
  const expectedHostnames = new Set(
    (env.TURNSTILE_HOSTNAMES ?? "").split(",")
      .map((hostname) => hostname.trim().toLowerCase())
      .filter(Boolean),
  );
  if (!env.TURNSTILE_SECRET || !token || expectedHostnames.size === 0) {
    console.error(JSON.stringify({ event: "turnstile_configuration_missing_or_invalid" }));
    return false;
  }

  try {
    const response = await fetch(TURNSTILE_SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        secret: env.TURNSTILE_SECRET,
        response: token,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      console.error(
        JSON.stringify({ event: "turnstile_siteverify_failed", status: response.status }),
      );
      return false;
    }

    const result: unknown = await response.json();
    if (typeof result !== "object" || result === null || Array.isArray(result)) {
      console.error(JSON.stringify({ event: "turnstile_siteverify_invalid_response" }));
      return false;
    }

    const verification = result as TurnstileResult;
    const valid =
      verification.success === true &&
      verification.action === expectedAction &&
      typeof verification.hostname === "string" &&
      expectedHostnames.has(verification.hostname.toLowerCase());
    if (!valid) {
      console.warn(JSON.stringify({ event: "turnstile_token_rejected", action: expectedAction }));
    }
    return valid;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "turnstile_siteverify_error",
        errorType: error instanceof Error ? error.name : "unknown",
      }),
    );
    return false;
  }
}

async function secureEquals(left: string, right: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [leftDigest, rightDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(left)),
    crypto.subtle.digest("SHA-256", encoder.encode(right)),
  ]);
  return crypto.subtle.timingSafeEqual(leftDigest, rightDigest);
}

async function hasWebhookSecrets(
  env: AppBindings,
  pathSecret: string,
  headerSecret: string,
): Promise<boolean> {
  if (
    !env.TELEGRAM_WEBHOOK_SECRET ||
    !env.TELEGRAM_SECRET_TOKEN ||
    !pathSecret ||
    !headerSecret
  ) {
    return false;
  }

  const [validPathSecret, validHeaderSecret] = await Promise.all([
    secureEquals(pathSecret, env.TELEGRAM_WEBHOOK_SECRET),
    secureEquals(headerSecret, env.TELEGRAM_SECRET_TOKEN),
  ]);
  return validPathSecret && validHeaderSecret;
}

app.get("/", (c) => {
  c.header(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'unsafe-inline' https://challenges.cloudflare.com; style-src 'unsafe-inline'; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
  return c.html(homePage(c.env.TURNSTILE_SITE_KEY));
});

app.post("/telegram/:secret", async (c) => {
  const pathSecret = c.req.param("secret");
  const headerSecret = c.req.header("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!(await hasWebhookSecrets(c.env, pathSecret, headerSecret))) {
    return c.body(null, 404);
  }

  const contentLength = Number(c.req.header("content-length") ?? 0);
  if (contentLength > 64 * 1024) {
    return c.body(null, 413);
  }

  let update: unknown;
  try {
    update = await c.req.json();
  } catch {
    return c.json({ ok: true });
  }

  let approvedRequestId: string | null;
  try {
    approvedRequestId = await handleTelegramUpdate(c.env, update);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "telegram_update_failed",
        errorType: error instanceof Error ? error.name : "unknown",
      }),
    );
    return c.json({ ok: false }, 500);
  }

  if (approvedRequestId) {
    c.executionCtx.waitUntil(
      processQueuedJob(c.env, approvedRequestId).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            event: "immediate_job_start_failed",
            requestId: approvedRequestId,
            errorType: error instanceof Error ? error.name : "unknown",
          }),
        );
      }),
    );
  }

  return c.json({ ok: true });
});

app.post("/mediawiki/preview/:secret", async (c) => {
  const pathSecret = c.req.param("secret");
  const headerSecret = c.req.header("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!(await hasWebhookSecrets(c.env, pathSecret, headerSecret))) {
    return c.body(null, 404);
  }

  const contentLength = Number(c.req.header("content-length") ?? 0);
  if (contentLength > 4096) {
    return c.json({ error: "Request body is too large." }, 413);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body." }, 400);
  }

  const input = parseRequestInput(body);
  if (!input) {
    return c.json({ error: "Invalid request. Check type, target, and note length." }, 400);
  }

  try {
    const wiki = new MediaWikiClient(c.env);
    await wiki.login();
    const page = await wiki.listPages(input.type, input.target, null, 50);
    return c.json({
      type: input.type,
      target: input.target,
      titles: page.titles,
      hasMore: page.continuation !== null,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "mediawiki_preview_failed",
        type: input.type,
        errorType: error instanceof Error ? error.name : "unknown",
        errorCode: error instanceof MediaWikiApiError ? error.code : undefined,
      }),
    );
    return c.json({ error: "Could not read the MediaWiki page list. Check Worker logs." }, 502);
  }
});

app.post("/request", async (c) => {
  const contentLength = Number(c.req.header("content-length") ?? 0);
  if (contentLength > 4096) {
    return c.json({ error: "Request body is too large." }, 413);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body." }, 400);
  }

  const input = parseRequestInput(body);
  if (!input) {
    return c.json({ error: "That didn't look right. Pick Category or Template, enter a name under 200 characters, and keep the note under 500." }, 400);
  }

  if (!(await verifyTurnstile(c.env, parseTurnstileToken(body), "refresh_request"))) {
    return c.json({ error: "Complete the security check and try again." }, 403);
  }

  const hourlySubmissionLimit = getHourlySubmissionLimit(c.env);
  if (hourlySubmissionLimit === null) {
    console.error(JSON.stringify({ event: "invalid_submission_rate_limit_configuration" }));
    return c.json({ error: "The service is temporarily unavailable." }, 500);
  }

  const nowMs = Date.now();
  const requesterIp = c.req.header("CF-Connecting-IP")?.trim() || "unknown";
  const requesterHash = await hashRequesterIp(requesterIp, c.env.REQUESTER_HASH_SECRET);
  if (!requesterHash) {
    console.error(JSON.stringify({ event: "requester_hash_secret_missing_or_weak" }));
    return c.json({ error: "The service is temporarily unavailable." }, 500);
  }
  const requestCount = await consumeRequesterRateLimit(c.env, requesterHash, nowMs);

  if (requestCount === null) {
    return c.json({ error: "Unable to process request." }, 500);
  }
  if (requestCount > hourlySubmissionLimit) {
    return c.json({ error: "You've hit the hourly limit. Try again in a bit." }, 429);
  }

  const id = crypto.randomUUID();
  const createdAt = new Date(nowMs).toISOString();
  const inserted = await c.env.DB.prepare(
    `INSERT INTO requests (
       id, type, target, note, status, requester_hash, created_at, updated_at
     )
     SELECT ?, ?, ?, ?, 'pending', ?, ?, ?
     WHERE (SELECT COUNT(*) FROM requests WHERE status = 'pending') < ?
     ON CONFLICT (type, target COLLATE NOCASE) WHERE status = 'pending' DO NOTHING
     RETURNING id`,
  )
    .bind(
      id,
      input.type,
      input.target,
      input.note,
      requesterHash,
      createdAt,
      createdAt,
      MAX_PENDING_REQUESTS,
    )
    .first<{ id: string }>();

  if (!inserted) {
    const duplicate = await c.env.DB.prepare(
      `SELECT id FROM requests
       WHERE type = ? AND target = ? COLLATE NOCASE AND status = 'pending'
       LIMIT 1`,
    )
      .bind(input.type, input.target)
      .first<{ id: string }>();

    if (duplicate) {
      return c.json({ error: "Someone already asked for that one, and it's waiting for review." }, 409);
    }

    return c.json({ error: "Lots of requests are waiting for review right now. Please try again later." }, 429);
  }

  const request: WikiRequest = { id, ...input };
  let telegramMessageId: number;
  try {
    telegramMessageId = await sendRequestNotification(c.env, request);
  } catch (error) {
    await c.env.DB.prepare(
      "UPDATE requests SET status = 'notification_failed', updated_at = ? WHERE id = ?",
    )
      .bind(new Date().toISOString(), id)
      .run();

    console.error(
      JSON.stringify({
        event: "telegram_notification_failed",
        requestId: id,
        errorType: error instanceof Error ? error.name : "unknown",
      }),
    );
    return c.json({ error: "Request saved, but the admin could not be notified." }, 502);
  }

  await c.env.DB.prepare(
    "UPDATE requests SET telegram_message_id = ?, updated_at = ? WHERE id = ?",
  )
    .bind(telegramMessageId, new Date().toISOString(), id)
    .run();

  console.log(JSON.stringify({ event: "request_created", requestId: id, type: input.type }));
  return c.json({ id, status: "pending" }, 201);
});

app.post("/message", async (c) => {
  const contentLength = Number(c.req.header("content-length") ?? 0);
  if (contentLength > 8192) {
    return c.json({ error: "Message is too large." }, 413);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body." }, 400);
  }

  const message = parseAdminMessage(body);
  if (!message) {
    return c.json({ error: "Enter a message of up to 2,000 characters." }, 400);
  }

  if (!(await verifyTurnstile(c.env, parseTurnstileToken(body), "admin_message"))) {
    return c.json({ error: "Complete the security check and try again." }, 403);
  }

  const hourlySubmissionLimit = getHourlySubmissionLimit(c.env);
  if (hourlySubmissionLimit === null) {
    console.error(JSON.stringify({ event: "invalid_submission_rate_limit_configuration" }));
    return c.json({ error: "The service is temporarily unavailable." }, 500);
  }

  const requesterIp = c.req.header("CF-Connecting-IP")?.trim() || "unknown";
  const requesterHash = await hashRequesterIp(requesterIp, c.env.REQUESTER_HASH_SECRET);
  if (!requesterHash) {
    console.error(JSON.stringify({ event: "requester_hash_secret_missing_or_weak" }));
    return c.json({ error: "The service is temporarily unavailable." }, 500);
  }
  const requestCount = await consumeRequesterRateLimit(c.env, requesterHash, Date.now());
  if (requestCount === null) {
    return c.json({ error: "Unable to process message." }, 500);
  }
  if (requestCount > hourlySubmissionLimit) {
    return c.json({ error: "You've hit the hourly limit. Try again in a bit." }, 429);
  }

  try {
    await sendAdminMessage(c.env, message);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "admin_message_notification_failed",
        errorType: error instanceof Error ? error.name : "unknown",
      }),
    );
    return c.json({ error: "Could not deliver the message. Try again later." }, 502);
  }

  console.log(JSON.stringify({ event: "admin_message_sent", length: message.length }));
  return c.json({ status: "sent" });
});

app.post("/complaint", async (c) => {
  const contentLength = Number(c.req.header("content-length") ?? 0);
  if (contentLength > 8192) {
    return c.json({ error: "Complaint is too large." }, 413);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body." }, 400);
  }

  const complaint = parseComplaintInput(body);
  if (!complaint) {
    return c.json({
      error: "Enter a title and description, and provide up to 5 valid HTTP or HTTPS URLs.",
    }, 400);
  }

  if (!(await verifyTurnstile(c.env, parseTurnstileToken(body), "file_complaint"))) {
    return c.json({ error: "Complete the security check and try again." }, 403);
  }

  const hourlySubmissionLimit = getHourlySubmissionLimit(c.env);
  if (hourlySubmissionLimit === null) {
    console.error(JSON.stringify({ event: "invalid_submission_rate_limit_configuration" }));
    return c.json({ error: "The service is temporarily unavailable." }, 500);
  }

  const requesterIp = c.req.header("CF-Connecting-IP")?.trim() || "unknown";
  const requesterHash = await hashRequesterIp(requesterIp, c.env.REQUESTER_HASH_SECRET);
  if (!requesterHash) {
    console.error(JSON.stringify({ event: "requester_hash_secret_missing_or_weak" }));
    return c.json({ error: "The service is temporarily unavailable." }, 500);
  }
  const requestCount = await consumeRequesterRateLimit(c.env, requesterHash, Date.now());
  if (requestCount === null) {
    return c.json({ error: "Unable to process complaint." }, 500);
  }
  if (requestCount > hourlySubmissionLimit) {
    return c.json({ error: "You've hit the hourly limit. Try again in a bit." }, 429);
  }

  try {
    await sendComplaintNotification(c.env, complaint);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "complaint_notification_failed",
        errorType: error instanceof Error ? error.name : "unknown",
      }),
    );
    return c.json({ error: "Could not deliver the complaint. Try again later." }, 502);
  }

  console.log(JSON.stringify({ event: "complaint_sent" }));
  return c.json({ status: "sent" });
});

export default {
  async fetch(request: Request, env: AppBindings, ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request, env, ctx);
  },
  async scheduled(
    _controller: ScheduledController,
    env: AppBindings,
    _ctx: ExecutionContext,
  ): Promise<void> {
    await processScheduledJobs(env);
  },
} satisfies ExportedHandler<AppBindings>;