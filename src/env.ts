import type { QueueMessage } from "./core/sending";

export interface Env {
  /** The built dashboard SPA (app/dist), served under /admin. */
  ASSETS?: Fetcher;
  DB: D1Database;
  IMAGES: R2Bucket;
  EMAIL: SendEmail;
  SEND: Queue<QueueMessage>;
  SIGNUP_LIMITER?: RateLimit;

  // Secrets
  APP_SECRET: string; // optional at deploy time; generated and stored in D1 if unset
  ADMIN_EMAILS: string;
  SYSTEM_FROM_EMAIL?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_REGION?: string;

  // Cloudflare connection (all optional; see README "Connect Cloudflare")
  CF_OAUTH_CLIENT_ID?: string;
  CF_OAUTH_CLIENT_SECRET?: string;
  CF_OAUTH_SCOPES?: string;
  CF_OAUTH_REDIRECT_URI?: string;
  OAUTH_RELAY?: string;
  EVENTS_QUEUE_NAME?: string;
  CF_API_BASE?: string; // local development against a mock Cloudflare API only

  // Vars
  PUBLIC_URL?: string;
  SEND_BATCH_SIZE?: string;
  PAUSE_BOUNCE_RATE?: string;
  PAUSE_COMPLAINT_RATE?: string;
}
