import type { AppBindings, ComplaintInput, RequestType, WikiRequest } from "./types";

const REQUESTS_PER_PAGE = 12;

interface TelegramRequestRow extends WikiRequest {
  status: string;
  telegram_message_id: number | null;
}

interface TelegramKeyboardButton {
  text: string;
  callback_data: string;
}

interface TelegramInlineKeyboard {
  inline_keyboard: TelegramKeyboardButton[][];
}

interface TelegramCommandMessage {
  chatId: number;
  senderId: number;
  text: string;
}

interface TelegramCallback {
  id: string;
  senderId: number;
  data: string;
  messageId: number | null;
  chatId: number | null;
}

interface RequestAction {
  action: "accept" | "reject";
  requestId: string;
  page: number | null;
}

export class TelegramApiError extends Error {
  constructor(method: string) {
    super(`Telegram ${method} failed`);
    this.name = "TelegramApiError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTelegramSuccess(value: unknown): value is { ok: true; result: unknown } {
  return isRecord(value) && value.ok === true && "result" in value;
}

function telegramErrorCode(value: unknown): number | undefined {
  if (!isRecord(value) || typeof value.error_code !== "number") {
    return undefined;
  }
  return value.error_code;
}

async function callTelegram(
  env: AppBindings,
  method: string,
  parameters: Record<string, unknown>,
): Promise<unknown> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    throw new TelegramApiError(method);
  }

  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(parameters),
    });
  } catch {
    console.error(JSON.stringify({ event: "telegram_api_network_error", method }));
    throw new TelegramApiError(method);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    console.error(
      JSON.stringify({
        event: "telegram_api_invalid_response",
        method,
        httpStatus: response.status,
      }),
    );
    throw new TelegramApiError(method);
  }

  if (!response.ok || !isTelegramSuccess(payload)) {
    console.error(
      JSON.stringify({
        event: "telegram_api_rejected",
        method,
        httpStatus: response.status,
        telegramErrorCode: telegramErrorCode(payload),
      }),
    );
    throw new TelegramApiError(method);
  }

  return payload.result;
}

function parseMessageId(value: unknown): number | null {
  if (!isRecord(value) || typeof value.message_id !== "number") {
    return null;
  }
  return Number.isInteger(value.message_id) ? value.message_id : null;
}

async function sendMessage(
  env: AppBindings,
  chatId: string | number,
  text: string,
  replyMarkup?: TelegramInlineKeyboard,
  parseMode?: "HTML",
): Promise<number> {
  const result = await callTelegram(env, "sendMessage", {
    chat_id: chatId,
    text,
    ...(parseMode ? { parse_mode: parseMode } : {}),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
  const messageId = parseMessageId(result);
  if (messageId === null) {
    throw new TelegramApiError("sendMessage");
  }
  return messageId;
}

async function answerCallbackQuery(
  env: AppBindings,
  callbackQueryId: string,
  text?: string,
): Promise<void> {
  await callTelegram(env, "answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    ...(text ? { text } : {}),
  });
}

async function editMessageText(
  env: AppBindings,
  chatId: number,
  messageId: number,
  text: string,
  replyMarkup?: TelegramInlineKeyboard,
): Promise<void> {
  await callTelegram(env, "editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

export async function editRequestNotification(
  env: AppBindings,
  messageId: number,
  text: string,
): Promise<void> {
  if (!env.ADMIN_TELEGRAM_ID) {
    throw new TelegramApiError("editMessageText");
  }
  await editMessageText(env, Number(env.ADMIN_TELEGRAM_ID), messageId, text, {
    inline_keyboard: [],
  });
}

function requestTypeLabel(type: RequestType): string {
  return type === "category" ? "Category members" : "Pages using a template";
}

function decisionKeyboard(requestId: string, page?: number): TelegramInlineKeyboard {
  const suffix = page === undefined ? "" : `:${page}`;
  return {
    inline_keyboard: [
      [
        { text: "Accept & start", callback_data: `accept:${requestId}${suffix}` },
        { text: "Reject", callback_data: `reject:${requestId}${suffix}` },
      ],
    ],
  };
}

export async function sendRequestNotification(
  env: AppBindings,
  request: WikiRequest,
): Promise<number> {
  if (!env.ADMIN_TELEGRAM_ID) {
    throw new TelegramApiError("sendMessage");
  }

  const text = [
    "Wiki refresh request",
    `ID: ${request.id}`,
    requestTypeLabel(request.type),
    `Target: ${request.type === "category" ? "Category" : "Template"}:${request.target}`,
    ...(request.note ? [`Note: ${request.note}`] : []),
  ].join("\n");

  return sendMessage(env, env.ADMIN_TELEGRAM_ID, text, decisionKeyboard(request.id));
}

export async function sendAdminMessage(env: AppBindings, message: string): Promise<void> {
  if (!env.ADMIN_TELEGRAM_ID) {
    throw new TelegramApiError("sendMessage");
  }

  await sendMessage(
    env,
    env.ADMIN_TELEGRAM_ID,
    ["Message from WikiHelper", "", message].join("\n"),
  );
}

export async function sendComplaintNotification(
  env: AppBindings,
  complaint: ComplaintInput,
): Promise<void> {
  if (!env.ADMIN_TELEGRAM_ID) {
    throw new TelegramApiError("sendMessage");
  }

  await sendMessage(
    env,
    env.ADMIN_TELEGRAM_ID,
    [
      "📝 <b>New complaint</b>",
      "",
      `<b>${escapeHtml(complaint.title)}</b>`,
      "",
      escapeHtml(complaint.description),
      ...(complaint.affectedUrls.length > 0
        ? [
            "",
            "<b>Affected pages</b>",
            ...complaint.affectedUrls.map(
              (url, index) =>
                `${index + 1}. <a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`,
            ),
          ]
        : []),
    ].join("\n"),
    undefined,
    "HTML",
  );
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      case "'": return "&#39;";
      default: return character;
    }
  });
}

function parseCallback(value: unknown): TelegramCallback | null {
  if (!isRecord(value) || typeof value.id !== "string" || !isRecord(value.from)) {
    return null;
  }

  const senderId = value.from.id;
  if (typeof senderId !== "number" || !Number.isSafeInteger(senderId)) {
    return null;
  }

  let messageId: number | null = null;
  let chatId: number | null = null;
  if (isRecord(value.message)) {
    if (typeof value.message.message_id === "number") {
      messageId = value.message.message_id;
    }
    if (isRecord(value.message.chat) && typeof value.message.chat.id === "number") {
      chatId = value.message.chat.id;
    }
  }

  return {
    id: value.id,
    senderId,
    data: typeof value.data === "string" ? value.data : "",
    messageId,
    chatId,
  };
}

function parseCommandMessage(value: unknown): TelegramCommandMessage | null {
  if (
    !isRecord(value) ||
    !isRecord(value.from) ||
    !isRecord(value.chat) ||
    typeof value.from.id !== "number" ||
    !Number.isSafeInteger(value.from.id) ||
    typeof value.chat.id !== "number" ||
    !Number.isSafeInteger(value.chat.id) ||
    typeof value.text !== "string"
  ) {
    return null;
  }

  return { chatId: value.chat.id, senderId: value.from.id, text: value.text };
}

function parseRequestAction(data: string): RequestAction | null {
  const match = /^(accept|reject):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::([1-9]\d*))?$/i.exec(
    data,
  );
  if (!match) {
    return null;
  }

  const page = match[3] === undefined ? null : Number(match[3]);
  if (page !== null && (!Number.isSafeInteger(page) || page > 100)) {
    return null;
  }

  return {
    action: match[1] === "accept" ? "accept" : "reject",
    requestId: match[2],
    page,
  };
}

function parseCommand(text: string): { command: string; args: string[] } | null {
  const [rawCommand, ...args] = text.trim().split(/\s+/);
  if (!rawCommand?.startsWith("/")) {
    return null;
  }

  const command = rawCommand.split("@", 1)[0].toLowerCase();
  if (!["/start", "/help", "/requests"].includes(command)) {
    return null;
  }

  return { command, args };
}

async function sendHelp(env: AppBindings, chatId: number): Promise<void> {
  await sendMessage(
    env,
    chatId,
    [
      "Wiki refresh requests",
      "Use the request form to ask for a category or template refresh.",
      "/requests — list pending requests",
      "/requests 2 — show another page",
      "Accept & start begins the refresh immediately; large jobs continue in scheduled batches.",
    ].join("\n"),
  );
}

async function loadRequestPage(
  env: AppBindings,
  requestedPage: number,
  notice?: string,
): Promise<{ text: string; keyboard?: TelegramInlineKeyboard }> {
  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM requests WHERE status = 'pending'",
  ).first<{ count: number }>();
  const total = count?.count ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / REQUESTS_PER_PAGE));
  const page = Math.min(requestedPage, pageCount);

  if (total === 0) {
    return { text: notice ? `${notice}\n\nThere are no pending requests.` : "There are no pending requests." };
  }

  const results = await env.DB.prepare(
    `SELECT id, type, target, note, status, telegram_message_id
     FROM requests
     WHERE status = 'pending'
     ORDER BY created_at DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(REQUESTS_PER_PAGE, (page - 1) * REQUESTS_PER_PAGE)
    .all<TelegramRequestRow>();
  const requests = results.results;

  const pageHint =
    page < pageCount
      ? `Page ${page} of ${pageCount} · use /requests ${page + 1} for the next page`
      : `Page ${page} of ${pageCount} · end of pending requests`;
  const lines = [
    ...(notice ? [notice, ""] : []),
    `Pending requests (${total})`,
    pageHint,
    "",
    ...requests.map(
      (request, index) =>
        `${(page - 1) * REQUESTS_PER_PAGE + index + 1}. ${request.type === "category" ? "Category" : "Template"}: ${request.target}`,
    ),
  ];

  return {
    text: lines.join("\n"),
    keyboard: {
      inline_keyboard: requests.map((request) => [
        { text: "Accept & start", callback_data: `accept:${request.id}:${page}` },
        { text: "Reject", callback_data: `reject:${request.id}:${page}` },
      ]),
    },
  };
}

async function handleCommand(
  env: AppBindings,
  message: TelegramCommandMessage,
): Promise<void> {
  if (
    String(message.senderId) !== env.ADMIN_TELEGRAM_ID ||
    String(message.chatId) !== env.ADMIN_TELEGRAM_ID
  ) {
    return;
  }

  const parsed = parseCommand(message.text);
  if (!parsed) {
    return;
  }

  if (parsed.command !== "/requests") {
    await sendHelp(env, message.chatId);
    return;
  }

  let page = 1;
  if (parsed.args.length > 1 || (parsed.args.length === 1 && !/^\d+$/.test(parsed.args[0]))) {
    await sendMessage(env, message.chatId, "Usage: /requests [page]");
    return;
  }
  if (parsed.args.length === 1) {
    page = Number(parsed.args[0]);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100) {
      await sendMessage(env, message.chatId, "Usage: /requests [page]");
      return;
    }
  }

  const listing = await loadRequestPage(env, page);
  await sendMessage(env, message.chatId, listing.text, listing.keyboard);
}

function statusMessage(request: TelegramRequestRow): string {
  const title = `${request.type === "category" ? "Category" : "Template"}:${request.target}`;
  if (request.status === "accepted") {
    return [
      "ACCEPTED — REFRESH STARTING",
      `Target: ${title}`,
      `Request ID: ${request.id}`,
      "The refresh is starting now. Large jobs continue in scheduled batches.",
    ].join("\n");
  }
  if (request.status === "rejected") {
    return [
      "REJECTED",
      `Target: ${title}`,
      `Request ID: ${request.id}`,
      "No wiki changes were made.",
    ].join("\n");
  }
  return [
    `Request status: ${request.status}`,
    `Target: ${title}`,
    `Request ID: ${request.id}`,
    "No wiki changes were made by this action.",
  ].join("\n");
}

async function handleCallback(
  env: AppBindings,
  callback: TelegramCallback,
): Promise<string | null> {
  if (String(callback.senderId) !== env.ADMIN_TELEGRAM_ID) {
    return null;
  }

  if (callback.chatId !== null && String(callback.chatId) !== env.ADMIN_TELEGRAM_ID) {
    return null;
  }

  const action = parseRequestAction(callback.data);
  await answerCallbackQuery(
    env,
    callback.id,
    action ? "Processing request…" : "This request action is invalid.",
  );
  if (!action) {
    return null;
  }
  if (callback.messageId === null || callback.chatId === null) {
    return null;
  }

  const request = await env.DB.prepare(
    `SELECT id, type, target, note, status, telegram_message_id
     FROM requests
     WHERE id = ?
     LIMIT 1`,
  )
    .bind(action.requestId)
    .first<TelegramRequestRow>();

  if (!request) {
    await editMessageText(env, callback.chatId, callback.messageId, "This request no longer exists.", {
      inline_keyboard: [],
    });
    return null;
  }

  if (action.page === null && request.telegram_message_id !== callback.messageId) {
    return null;
  }

  const nextStatus = action.action === "accept" ? "accepted" : "rejected";
  const updated = await env.DB.prepare(
    `UPDATE requests
     SET status = ?, job_queued = ?, updated_at = ?
     WHERE id = ? AND status = 'pending'
     RETURNING id, type, target, note, status, telegram_message_id`,
  )
    .bind(
      nextStatus,
      action.action === "accept" ? 1 : 0,
      new Date().toISOString(),
      action.requestId,
    )
    .first<TelegramRequestRow>();

  const finalRequest =
    updated ??
    (await env.DB.prepare(
      `SELECT id, type, target, note, status, telegram_message_id
       FROM requests
       WHERE id = ?
       LIMIT 1`,
    )
      .bind(action.requestId)
      .first<TelegramRequestRow>());

  if (!finalRequest) {
    await editMessageText(env, callback.chatId, callback.messageId, "This request no longer exists.", {
      inline_keyboard: [],
    });
    return null;
  }

  if (updated) {
    console.log(
      JSON.stringify({
        event: "telegram_request_decision",
        requestId: finalRequest.id,
        status: finalRequest.status,
      }),
    );
  }

  if (action.page !== null) {
    const decision = finalRequest.status === "accepted" ? "Accepted" : "Rejected";
    const notice = updated
      ? `${decision}: ${finalRequest.type === "category" ? "Category" : "Template"}:${finalRequest.target}. ${action.action === "accept" ? "The refresh is starting now." : "No wiki changes were made."}`
      : `Already ${finalRequest.status}: ${finalRequest.type === "category" ? "Category" : "Template"}:${finalRequest.target}.`;
    const listing = await loadRequestPage(env, action.page, notice);
    await editMessageText(
      env,
      callback.chatId,
      callback.messageId,
      listing.text,
      listing.keyboard ?? { inline_keyboard: [] },
    );
    return updated && action.action === "accept" ? finalRequest.id : null;
  }

  await editMessageText(
    env,
    callback.chatId,
    callback.messageId,
    statusMessage(finalRequest),
    { inline_keyboard: [] },
  );
  return updated && action.action === "accept" ? finalRequest.id : null;
}

export async function handleTelegramUpdate(env: AppBindings, value: unknown): Promise<string | null> {
  if (!isRecord(value)) {
    return null;
  }

  if (value.callback_query !== undefined) {
    const callback = parseCallback(value.callback_query);
    if (callback) {
      return handleCallback(env, callback);
    }
    return null;
  }

  const message = parseCommandMessage(value.message);
  if (message) {
    await handleCommand(env, message);
  }
  return null;
}
