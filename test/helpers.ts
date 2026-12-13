import { env } from "cloudflare:workers";
import { vi } from "vitest";
import type { Env } from "../src/env";
import { makeCtx, type Ctx } from "../src/core/context";
import { createPublication } from "../src/core/publications";
import { createApiKey } from "../src/core/apikeys";
import type { QueueMessage } from "../src/core/sending";

export const testEnv = env as unknown as Env;

export interface SentMail {
  to: string;
  from: unknown;
  subject: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
}

/** Capture outgoing email instead of sending it. `impl` can throw to simulate provider errors. */
export function captureEmail(impl?: (m: SentMail, n: number) => void) {
  const sent: SentMail[] = [];
  const spy = vi.spyOn(testEnv.EMAIL, "send").mockImplementation(async (m: any) => {
    impl?.(m, sent.length);
    sent.push(m);
    return { messageId: `msg-${sent.length}-${Math.random().toString(36).slice(2, 8)}` };
  });
  return { sent, spy };
}

/** Capture queue messages so tests drive the consumer step by step. */
export function captureQueue() {
  const messages: QueueMessage[] = [];
  vi.spyOn(testEnv.SEND, "send").mockImplementation(async (b: any) => {
    messages.push(b);
    return undefined as any;
  });
  vi.spyOn(testEnv.SEND, "sendBatch").mockImplementation(async (bs: any) => {
    for (const b of bs) messages.push(b.body);
    return undefined as any;
  });
  return messages;
}

let n = 0;
export async function setupPublication(overrides: Record<string, unknown> = {}) {
  const ctx = makeCtx(testEnv, "user:owner@example.com");
  const pub = await createPublication(ctx, {
    name: `AI Game Vault ${++n}`,
    slug: `vault-${n}-${Math.random().toString(36).slice(2, 6)}`,
    fromEmail: "digest@news.aigamevault.com",
    fromName: "AI Game Vault",
    footerAddress: "J146 LLC, 30 N Gould St, Ste R, Sheridan, WY 82801, United States",
    allowedOrigins: ["https://aigamevault.com"],
    websiteUrl: "https://aigamevault.com",
    ...overrides,
  });
  const { key } = await createApiKey(ctx, pub.id, "aigamevault", ["subscribers:write", "campaigns:write", "read"]);
  return { ctx, pub, key };
}

export async function seedActive(ctx: Ctx, publicationId: string, count: number, tags: string[] = []) {
  const t = Date.now();
  const stmts = [];
  for (let i = 0; i < count; i++) {
    const id = `sub_seed${String(i).padStart(5, "0")}${publicationId.slice(-6)}`;
    stmts.push(
      ctx.env.DB.prepare(
        "INSERT INTO subscribers (id, publication_id, email, status, source, tags, fields, created_at, confirmed_at) VALUES (?, ?, ?, 'active', 'seed', ?, '{}', ?, ?)",
      ).bind(id, publicationId, `reader${i}@example.org`, JSON.stringify(tags), t, t),
    );
  }
  for (let i = 0; i < stmts.length; i += 50) await ctx.env.DB.batch(stmts.slice(i, i + 50));
}

export function api(path: string, key: string, init: RequestInit = {}) {
  return (testEnvExports().fetch as (r: Request) => Promise<Response>)(
    new Request(`https://pigeonflare.test${path}`, {
      ...init,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(init.headers ?? {}) },
    }),
  );
}

import { exports } from "cloudflare:workers";
export function testEnvExports() {
  return (exports as any).default as { fetch: (r: Request) => Promise<Response> };
}
export const fetchWorker = (input: string, init?: RequestInit) => testEnvExports().fetch(new Request(`https://pigeonflare.test${input}`, init));
