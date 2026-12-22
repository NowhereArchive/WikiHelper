export type RequestType = "category" | "template";

export type AppBindings = Cloudflare.Env & {
  BOT_USERNAME: string;
  BOT_PASSWORD: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  TELEGRAM_SECRET_TOKEN: string;
  REQUESTER_HASH_SECRET: string;
  TURNSTILE_SECRET: string;
};

export interface WikiRequest {
  id: string;
  type: RequestType;
  target: string;
  note: string | null;
}

export interface NewRequestInput {
  type: RequestType;
  target: string;
  note: string | null;
}

export interface ComplaintInput {
  title: string;
  description: string;
  affectedUrls: string[];
}
