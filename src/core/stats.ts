import { sql } from "drizzle-orm";
import type { Ctx } from "./context";

const WEEK = 7 * 24 * 3600_000;

export async function subscriberStats(ctx: Ctx, publicationId: string, weeks = 12) {
  const byStatus = await ctx.db.all<{ status: string; n: number }>(
    sql`SELECT status, count(*) AS n FROM subscribers WHERE publication_id = ${publicationId} GROUP BY status`,
  );
  const statuses: Record<string, number> = { pending: 0, active: 0, unsubscribed: 0, bounced: 0, complained: 0 };
  for (const r of byStatus) statuses[r.status] = Number(r.n);

  // Weeks start on Monday 00:00 UTC.
  const d = new Date();
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const since = monday - (weeks - 1) * WEEK;
  const confirmed = await ctx.db.all<{ w: number; n: number }>(
    sql`SELECT CAST((confirmed_at - ${since}) / ${WEEK} AS INTEGER) AS w, count(*) AS n FROM subscribers
        WHERE publication_id = ${publicationId} AND confirmed_at >= ${since} GROUP BY w`,
  );
  const left = await ctx.db.all<{ w: number; n: number }>(
    sql`SELECT CAST((at - ${since}) / ${WEEK} AS INTEGER) AS w, count(*) AS n FROM events
        WHERE publication_id = ${publicationId} AND type IN ('unsubscribe','bounce','complaint') AND at >= ${since} GROUP BY w`,
  );
  const growth = Array.from({ length: weeks }, (_, i) => ({
    weekStart: new Date(since + i * WEEK).toISOString().slice(0, 10),
    confirmed: Number(confirmed.find((r) => Number(r.w) === i)?.n ?? 0),
    lost: Number(left.find((r) => Number(r.w) === i)?.n ?? 0),
  }));
  return { total: Object.values(statuses).reduce((a, b) => a + b, 0), byStatus: statuses, growthByWeek: growth };
}
