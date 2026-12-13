import type { QueueMessage } from "./core/sending";

export interface Env {
  DB: D1Database;
  IMAGES: R2Bucket;
  EMAIL: SendEmail;
  SEND: Queue<QueueMessage>;
  SIGNUP_LIMITER?: RateLimit;

  // Secrets
  APP_SECRET: string;
  ADMIN_EMAILS: string;
  SYSTEM_FROM_EMAIL?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_REGION?: string;

  // Vars
  PUBLIC_URL?: string;
  SEND_BATCH_SIZE?: string;
  PAUSE_BOUNCE_RATE?: string;
  PAUSE_COMPLAINT_RATE?: string;
}
