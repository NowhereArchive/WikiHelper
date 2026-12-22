import type { AppBindings, RequestType } from "./types";

const API_MAXLAG_SECONDS = 5;
const DEFAULT_RETRY_DELAY_MS = 60_000;
const MAX_INLINE_WAIT_MS = 2_000;

export interface MediaWikiPageBatch {
  titles: string[];
  continuation: Record<string, string> | null;
}

export interface PurgeResult {
  done: number;
  failed: number;
}

export class MediaWikiApiError extends Error {
  constructor(
    readonly code: string,
    readonly retryAfterMs?: number,
  ) {
    super(`MediaWiki API failed: ${code}`);
    this.name = "MediaWikiApiError";
  }
}

export class MediaWikiDeferredError extends Error {
  constructor(
    readonly code: string,
    readonly retryAfterMs: number,
  ) {
    super(`MediaWiki request deferred: ${code}`);
    this.name = "MediaWikiDeferredError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readRetryAfter(response: Response, error: Record<string, unknown> | null): number | null {
  const header = response.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.ceil(seconds * 1000);
    }

    const date = Date.parse(header);
    if (Number.isFinite(date)) {
      return Math.max(0, date - Date.now());
    }
  }

  if (error?.code === "maxlag" && typeof error.lag === "number" && Number.isFinite(error.lag)) {
    return Math.ceil(Math.max(1, error.lag) * 1000);
  }

  return null;
}

function readContinuation(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) {
    return null;
  }

  const continuation: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") {
      throw new MediaWikiApiError("invalid_continuation");
    }
    continuation[key] = item;
  }
  return continuation;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class MediaWikiClient {
  private readonly cookies = new Map<string, string>();
  private loggedIn = false;
  private apiHighLimits = false;
  private cooldownUntil = 0;

  constructor(private readonly env: AppBindings) {
    if (!env.WIKI_API_URL || !env.USER_AGENT || !env.BOT_USERNAME || !env.BOT_PASSWORD) {
      throw new MediaWikiApiError("missing_configuration");
    }

    let apiUrl: URL;
    try {
      apiUrl = new URL(env.WIKI_API_URL);
    } catch {
      throw new MediaWikiApiError("invalid_api_url");
    }
    if (apiUrl.protocol !== "https:" && apiUrl.hostname !== "localhost" && apiUrl.hostname !== "127.0.0.1") {
      throw new MediaWikiApiError("api_url_must_use_https");
    }
  }

  get purgeBatchSize(): number {
    return this.apiHighLimits ? 500 : 50;
  }

  async login(): Promise<void> {
    this.loggedIn = false;
    this.cookies.clear();

    const tokenResponse = await this.requestRaw({
      action: "query",
      meta: "tokens",
      type: "login",
    });
    const query = tokenResponse.query;
    const tokens = isRecord(query) ? query.tokens : null;
    const loginToken = isRecord(tokens) ? tokens.logintoken : null;
    if (typeof loginToken !== "string") {
      throw new MediaWikiApiError("login_token_missing");
    }

    const loginResponse = await this.requestRaw(
      {
        action: "login",
        lgname: this.env.BOT_USERNAME,
        lgpassword: this.env.BOT_PASSWORD,
        lgtoken: loginToken,
      },
      "POST",
    );
    const login = loginResponse.login;
    if (!isRecord(login) || login.result !== "Success") {
      throw new MediaWikiApiError("login_failed");
    }

    const userInfoResponse = await this.requestRaw({
      action: "query",
      meta: "userinfo",
      uiprop: "rights",
    });
    const userInfoQuery = userInfoResponse.query;
    const userInfo = isRecord(userInfoQuery) ? userInfoQuery.userinfo : null;
    const rights = isRecord(userInfo) ? userInfo.rights : null;
    this.apiHighLimits = Array.isArray(rights) && rights.includes("apihighlimits");
    this.loggedIn = true;
  }

  async listPages(
    type: RequestType,
    target: string,
    continuation: Record<string, string> | null,
    limit = 500,
  ): Promise<MediaWikiPageBatch> {
    const params: Record<string, string> =
      type === "category"
        ? {
            action: "query",
            list: "categorymembers",
            cmtitle: `Category:${target}`,
            cmtype: "page|file",
            cmlimit: String(limit),
          }
        : {
            action: "query",
            list: "embeddedin",
            eititle: `Template:${target}`,
            eilimit: String(limit),
          };

    if (continuation) {
      Object.assign(params, continuation);
    }

    const response = await this.request(params);
    const query = response.query;
    const pageResults = isRecord(query)
      ? query[type === "category" ? "categorymembers" : "embeddedin"]
      : null;
    if (!Array.isArray(pageResults)) {
      throw new MediaWikiApiError("page_list_missing");
    }

    const titles = pageResults.map((page) => {
      if (!isRecord(page) || typeof page.title !== "string") {
        throw new MediaWikiApiError("invalid_page_result");
      }
      return page.title;
    });
    return {
      titles,
      continuation: readContinuation(response.continue),
    };
  }

  async purgePages(titles: string[]): Promise<PurgeResult> {
    const response = await this.request(
      {
        action: "purge",
        titles: titles.join("|"),
        forcelinkupdate: "1",
      },
      "POST",
    );
    if (!Array.isArray(response.purge)) {
      throw new MediaWikiApiError("purge_response_missing");
    }

    const byTitle = new Map<string, Record<string, unknown>>();
    for (const result of response.purge) {
      if (isRecord(result) && typeof result.title === "string") {
        byTitle.set(result.title, result);
      }
    }

    let done = 0;
    let failed = 0;
    for (const title of titles) {
      const result = byTitle.get(title);
      if (result && "purged" in result) {
        done += 1;
      } else {
        failed += 1;
      }
    }
    return { done, failed };
  }

  private async request(
    params: Record<string, string>,
    method: "GET" | "POST" = "GET",
  ): Promise<Record<string, unknown>> {
    if (!this.loggedIn) {
      await this.login();
    }

    try {
      return await this.requestRaw(params, method);
    } catch (error) {
      if (
        error instanceof MediaWikiApiError &&
        (error.code === "assertuserfailed" || error.code === "notloggedin")
      ) {
        await this.login();
        return this.requestRaw(params, method);
      }
      throw error;
    }
  }

  private async requestRaw(
    params: Record<string, string>,
    method: "GET" | "POST" = "GET",
  ): Promise<Record<string, unknown>> {
    const cooldown = this.cooldownUntil - Date.now();
    if (cooldown > MAX_INLINE_WAIT_MS) {
      throw new MediaWikiDeferredError("retry_after", cooldown);
    }
    if (cooldown > 0) {
      await wait(cooldown);
    }

    const url = new URL(this.env.WIKI_API_URL);
    const requestHeaders = new Headers({
      accept: "application/json",
      "user-agent": this.env.USER_AGENT,
    });
    if (this.cookies.size > 0) {
      requestHeaders.set(
        "cookie",
        Array.from(this.cookies, ([name, value]) => `${name}=${value}`).join("; "),
      );
    }

    const parameters = new URLSearchParams({
      format: "json",
      formatversion: "2",
      maxlag: String(API_MAXLAG_SECONDS),
      ...params,
    });
    const init: RequestInit = { method, headers: requestHeaders };
    if (method === "POST") {
      requestHeaders.set("content-type", "application/x-www-form-urlencoded");
      init.body = parameters;
    }

    if (method === "GET") {
      parameters.forEach((value, key) => url.searchParams.set(key, value));
    }

    let response: Response;
    try {
      response = await fetch(url, init);
    } catch {
      throw new MediaWikiDeferredError("network_error", DEFAULT_RETRY_DELAY_MS);
    }

    this.captureCookies(response.headers);

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      if (response.status >= 500 || response.status === 429) {
        throw new MediaWikiDeferredError(
          "http_retry",
          readRetryAfter(response, null) ?? DEFAULT_RETRY_DELAY_MS,
        );
      }
      throw new MediaWikiApiError("invalid_json_response");
    }
    if (!isRecord(data)) {
      throw new MediaWikiApiError("invalid_response");
    }

    const apiError = isRecord(data.error) ? data.error : null;
    const retryAfter = readRetryAfter(response, apiError);
    if (apiError?.code === "maxlag" || response.status === 429 || response.status >= 500) {
      throw new MediaWikiDeferredError(
        typeof apiError?.code === "string" ? apiError.code : `http_${response.status}`,
        retryAfter ?? DEFAULT_RETRY_DELAY_MS,
      );
    }
    if (!response.ok) {
      throw new MediaWikiApiError(`http_${response.status}`);
    }
    if (apiError) {
      const code = typeof apiError.code === "string" ? apiError.code : "api_error";
      throw new MediaWikiApiError(code, retryAfter ?? undefined);
    }

    if (retryAfter !== null && retryAfter > 0) {
      this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + retryAfter);
    }

    if (isRecord(data.warnings) && Object.keys(data.warnings).length > 0) {
      const warningGroups = Object.keys(data.warnings);
      console.warn(JSON.stringify({ event: "mediawiki_api_warnings", groups: warningGroups }));
      this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + 1_000);
    }

    return data;
  }

  private captureCookies(headers: Headers): void {
    for (const cookie of headers.getSetCookie()) {
      const [pair, ...attributes] = cookie.split(";");
      const separator = pair.indexOf("=");
      if (separator <= 0) {
        continue;
      }

      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (!name) {
        continue;
      }

      const expired = attributes.some((attribute) => /^\s*max-age\s*=\s*0\s*$/i.test(attribute));
      if (expired) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }
}
