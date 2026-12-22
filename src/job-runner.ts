import { MediaWikiApiError, MediaWikiClient, MediaWikiDeferredError } from "./mediawiki";
import { editRequestNotification } from "./telegram";
import type { AppBindings, RequestType, WikiRequest } from "./types";

const MAX_JOBS_PER_RUN = 1;
const MAX_PURGE_BATCHES_PER_RUN = 3;
const MAX_LIST_PAGES_PER_RUN = 3;
const JOB_LEASE_MS = 10 * 60 * 1000;

interface RefreshJob extends WikiRequest {
  status: "accepted" | "running" | "completed" | "failed";
  total: number;
  done: number;
  failed: number;
  telegram_message_id: number | null;
  continuation: string | null;
  retry_after: string | null;
  lease_until: string | null;
}

interface JobCursor {
  titles: string[];
  continuation: Record<string, string> | null;
  listingComplete: boolean;
}

function initialCursor(): JobCursor {
  return { titles: [], continuation: null, listingComplete: false };
}

function parseCursor(serialized: string | null): JobCursor {
  if (!serialized) {
    return initialCursor();
  }

  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new MediaWikiApiError("invalid_saved_progress");
  }

  if (
    typeof value !== "object" ||
    value === null ||
    !("titles" in value) ||
    !Array.isArray(value.titles) ||
    !value.titles.every((title) => typeof title === "string") ||
    !("listingComplete" in value) ||
    typeof value.listingComplete !== "boolean" ||
    !("continuation" in value)
  ) {
    throw new MediaWikiApiError("invalid_saved_progress");
  }

  let continuation: Record<string, string> | null = null;
  if (value.continuation !== null) {
    if (
      typeof value.continuation !== "object" ||
      Array.isArray(value.continuation) ||
      Object.values(value.continuation).some((item) => typeof item !== "string")
    ) {
      throw new MediaWikiApiError("invalid_saved_progress");
    }

    continuation = {};
    for (const [key, item] of Object.entries(value.continuation)) {
      if (typeof item !== "string") {
        throw new MediaWikiApiError("invalid_saved_progress");
      }
      continuation[key] = item;
    }
  }

  return {
    titles: value.titles,
    continuation,
    listingComplete: value.listingComplete,
  };
}

function getBatchDelay(env: AppBindings): number {
  const delay = Number(env.BATCH_DELAY_MS);
  if (!Number.isInteger(delay) || delay < 0 || delay > 10_000) {
    throw new MediaWikiApiError("invalid_batch_delay");
  }
  return delay;
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function displayType(type: RequestType): string {
  return type === "category" ? "Category" : "Template";
}

function progressText(job: RefreshJob, isFinal: boolean): string {
  if (isFinal) {
    const outcome = job.status === "completed" ? "REFRESH COMPLETE" : "REFRESH FAILED";
    return [
      outcome,
      `${displayType(job.type)}:${job.target}`,
      `Pages found: ${job.total}`,
      `Purged: ${job.done}`,
      `Failed or missing: ${job.failed}`,
    ].join("\n");
  }

  return [
    "REFRESH IN PROGRESS",
    `${displayType(job.type)}:${job.target}`,
    `Pages found: ${job.total}`,
    `Purged: ${job.done}`,
    `Failed or missing: ${job.failed}`,
    job.retry_after
      ? "Waiting for MediaWiki before retrying."
      : "The worker is processing pages in batches.",
  ].join("\n");
}

async function updateTelegramProgress(
  env: AppBindings,
  job: RefreshJob,
  isFinal: boolean,
): Promise<void> {
  if (job.telegram_message_id === null) {
    return;
  }

  try {
    await editRequestNotification(env, job.telegram_message_id, progressText(job, isFinal));
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "mediawiki_progress_notification_failed",
        requestId: job.id,
        errorType: error instanceof Error ? error.name : "unknown",
      }),
    );
  }
}

async function notifyJobProgress(
  env: AppBindings,
  job: RefreshJob,
  total: number,
  done: number,
  failed: number,
): Promise<void> {
  await updateTelegramProgress(
    env,
    { ...job, total, done, failed, retry_after: null },
    false,
  );
}

async function persistProgress(
  env: AppBindings,
  job: RefreshJob,
  cursor: JobCursor,
  total: number,
  done: number,
  failed: number,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE requests
     SET continuation = ?, total = ?, done = ?, failed = ?,
         retry_after = NULL, updated_at = ?
     WHERE id = ? AND status = 'running' AND job_queued = 1`,
  )
    .bind(
      JSON.stringify(cursor),
      total,
      done,
      failed,
      new Date().toISOString(),
      job.id,
    )
    .run();
}

async function finishJob(
  env: AppBindings,
  job: RefreshJob,
  total: number,
  done: number,
  failed: number,
): Promise<void> {
  const status = failed === 0 ? "completed" : "failed";
  const updated = await env.DB.prepare(
    `UPDATE requests
     SET status = ?, job_queued = 0, continuation = NULL,
         retry_after = NULL, lease_until = NULL,
         total = ?, done = ?, failed = ?, updated_at = ?
     WHERE id = ? AND status = 'running' AND job_queued = 1
     RETURNING id, type, target, note, status, telegram_message_id,
               continuation, total, done, failed, retry_after, lease_until`,
  )
    .bind(status, total, done, failed, new Date().toISOString(), job.id)
    .first<RefreshJob>();

  if (updated) {
    await updateTelegramProgress(env, updated, true);
    console.log(
      JSON.stringify({
        event: "mediawiki_job_finished",
        requestId: job.id,
        status,
        total,
        done,
        failed,
      }),
    );
  }
}

async function deferJob(
  env: AppBindings,
  job: RefreshJob,
  code: string,
  retryAfterMs: number,
): Promise<void> {
  const retryAt = new Date(Date.now() + Math.max(1_000, retryAfterMs)).toISOString();
  const updated = await env.DB.prepare(
    `UPDATE requests
     SET retry_after = ?, lease_until = NULL, updated_at = ?
     WHERE id = ? AND status = 'running' AND job_queued = 1
     RETURNING id, type, target, note, status, telegram_message_id,
               continuation, total, done, failed, retry_after, lease_until`,
  )
    .bind(retryAt, new Date().toISOString(), job.id)
    .first<RefreshJob>();

  if (updated) {
    await updateTelegramProgress(env, updated, false);
  }
  console.log(
    JSON.stringify({
      event: "mediawiki_job_deferred",
      requestId: job.id,
      code,
      retryAt,
    }),
  );
}

async function failJob(
  env: AppBindings,
  job: RefreshJob,
  code: string,
  total: number,
  done: number,
  failed: number,
): Promise<void> {
  const remainingKnownPages = Math.max(0, total - done - failed);
  const finalFailed = failed + Math.max(1, remainingKnownPages);
  const updated = await env.DB.prepare(
    `UPDATE requests
     SET status = 'failed', job_queued = 0, retry_after = NULL,
         lease_until = NULL, total = ?, done = ?, failed = ?, updated_at = ?
     WHERE id = ? AND status = 'running' AND job_queued = 1
     RETURNING id, type, target, note, status, telegram_message_id,
               continuation, total, done, failed, retry_after, lease_until`,
  )
    .bind(total, done, finalFailed, new Date().toISOString(), job.id)
    .first<RefreshJob>();

  if (updated) {
    await updateTelegramProgress(env, updated, true);
  }
  console.error(JSON.stringify({ event: "mediawiki_job_failed", requestId: job.id, code }));
}

async function runJob(env: AppBindings, job: RefreshJob): Promise<void> {
  let cursor: JobCursor;
  try {
    cursor = parseCursor(job.continuation);
  } catch (error) {
    await failJob(
      env,
      job,
      error instanceof MediaWikiApiError ? error.code : "invalid_saved_progress",
      job.total,
      job.done,
      job.failed,
    );
    return;
  }

  let total = job.total;
  let done = job.done;
  let failed = job.failed;
  let purgeBatches = 0;
  let listPages = 0;

  try {
    const delay = getBatchDelay(env);
    const wiki = new MediaWikiClient(env);
    await wiki.login();

    while (purgeBatches < MAX_PURGE_BATCHES_PER_RUN) {
      while (
        cursor.titles.length === 0 &&
        !cursor.listingComplete &&
        listPages < MAX_LIST_PAGES_PER_RUN
      ) {
        const page = await wiki.listPages(job.type, job.target, cursor.continuation);
        listPages += 1;
        total += page.titles.length;
        cursor = {
          titles: page.titles,
          continuation: page.continuation,
          listingComplete: page.continuation === null,
        };
        await persistProgress(env, job, cursor, total, done, failed);
        await notifyJobProgress(env, job, total, done, failed);
        console.log(
          JSON.stringify({
            event: "mediawiki_pages_listed",
            requestId: job.id,
            pageCount: page.titles.length,
            total,
            hasMore: page.continuation !== null,
          }),
        );
      }

      if (cursor.titles.length === 0) {
        if (cursor.listingComplete) {
          await finishJob(env, job, total, done, failed);
          return;
        }
        break;
      }

      const batch = cursor.titles.slice(0, wiki.purgeBatchSize);
      const result = await wiki.purgePages(batch);
      cursor.titles = cursor.titles.slice(batch.length);
      done += result.done;
      failed += result.failed;
      purgeBatches += 1;
      await persistProgress(env, job, cursor, total, done, failed);
      console.log(
        JSON.stringify({
          event: "mediawiki_batch_purged",
          requestId: job.id,
          batchSize: batch.length,
          total,
          done,
          failed,
        }),
      );

      if (
        purgeBatches < MAX_PURGE_BATCHES_PER_RUN &&
        (cursor.titles.length > 0 || !cursor.listingComplete) &&
        delay > 0
      ) {
        await pause(delay);
      }
    }

    if (cursor.titles.length === 0 && cursor.listingComplete) {
      await finishJob(env, job, total, done, failed);
      return;
    }

    const updated = await env.DB.prepare(
      `UPDATE requests
       SET lease_until = NULL, updated_at = ?
       WHERE id = ? AND status = 'running' AND job_queued = 1
       RETURNING id, type, target, note, status, telegram_message_id,
                 continuation, total, done, failed, retry_after, lease_until`,
    )
      .bind(new Date().toISOString(), job.id)
      .first<RefreshJob>();
    if (updated) {
      await updateTelegramProgress(env, updated, false);
    }
  } catch (error) {
    if (error instanceof MediaWikiDeferredError) {
      await deferJob(env, job, error.code, error.retryAfterMs);
      return;
    }

    const code = error instanceof MediaWikiApiError ? error.code : "unexpected_worker_error";
    await failJob(env, job, code, total, done, failed);
  }
}

async function processJobs(env: AppBindings, requestId?: string): Promise<void> {
  for (let index = 0; index < MAX_JOBS_PER_RUN; index += 1) {
    const now = new Date().toISOString();
    const requestFilter = requestId ? "AND id = ?" : "";
    const query = env.DB.prepare(
      `SELECT id, type, target, note, status, telegram_message_id,
              continuation, total, done, failed, retry_after, lease_until
       FROM requests
       WHERE job_queued = 1
         AND status IN ('accepted', 'running')
         AND (retry_after IS NULL OR retry_after <= ?)
         AND (lease_until IS NULL OR lease_until <= ?)
         ${requestFilter}
       ORDER BY created_at ASC
       LIMIT 1`,
    );
    const candidate = await (requestId ? query.bind(now, now, requestId) : query.bind(now, now))
      .first<RefreshJob>();
    if (!candidate) {
      return;
    }

    const leaseUntil = new Date(Date.now() + JOB_LEASE_MS).toISOString();
    const claimed = await env.DB.prepare(
      `UPDATE requests
       SET status = 'running', lease_until = ?, updated_at = ?
       WHERE id = ? AND job_queued = 1
         AND status IN ('accepted', 'running')
         AND (retry_after IS NULL OR retry_after <= ?)
         AND (lease_until IS NULL OR lease_until <= ?)
       RETURNING id, type, target, note, status, telegram_message_id,
                 continuation, total, done, failed, retry_after, lease_until`,
    )
      .bind(leaseUntil, now, candidate.id, now, now)
      .first<RefreshJob>();
    if (claimed) {
      console.log(
        JSON.stringify({
          event: "mediawiki_job_started",
          requestId: claimed.id,
          type: claimed.type,
        }),
      );
      await updateTelegramProgress(env, claimed, false);
      await runJob(env, claimed);
    }
  }
}

export async function processQueuedJob(env: AppBindings, requestId: string): Promise<void> {
  await processJobs(env, requestId);
}

export async function processScheduledJobs(env: AppBindings): Promise<void> {
  await processJobs(env);
}
