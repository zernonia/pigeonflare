import { MIGRATIONS } from "./migrations.gen";

// Pigeonflare applies its own D1 migrations on first use, so a Deploy-button or Git deploy needs no
// extra step. It uses the same `d1_migrations` table as `wrangler d1 migrations apply`, so both agree.

let done: Promise<void> | null = null;

export function ensureMigrated(db: D1Database): Promise<void> {
  done ??= migrate(db).catch((err) => {
    done = null; // try again on the next request
    throw err;
  });
  return done;
}

export function splitStatements(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function applied(db: D1Database): Promise<Set<string>> {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
  ).run();
  const rows = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
  return new Set(rows.results.map((r) => r.name));
}

/** Apply pending migrations now (no memo). */
export async function runMigrations(db: D1Database) {
  return migrate(db);
}

async function migrate(db: D1Database) {
  let have = await applied(db);
  for (const m of MIGRATIONS) {
    if (have.has(m.name)) continue;
    // One batch = one transaction: the schema change and its bookkeeping row land together.
    const stmts = [...splitStatements(m.sql).map((s) => db.prepare(s)), db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(m.name)];
    try {
      await db.batch(stmts);
      console.log(`applied migration ${m.name}`);
    } catch (err) {
      // Another isolate may have applied it at the same moment.
      have = await applied(db);
      if (!have.has(m.name)) throw err;
    }
  }
}
