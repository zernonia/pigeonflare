import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { MIGRATIONS } from "../src/db/migrations.gen";
import { ensureMigrated, runMigrations, splitStatements } from "../src/db/migrate";

const DB = (env as unknown as { DB: D1Database }).DB;
const tables = async () =>
  (await DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all<{ name: string }>()).results.map(
    (r) => r.name,
  );

describe("self-applying migrations", () => {
  it("embeds every migration file, in order", () => {
    expect(MIGRATIONS.map((m) => m.name)).toEqual(["0000_init.sql", "0001_cloudflare_connection.sql", "0002_archive_enabled.sql", "0003_campaign_hidden.sql"]);
    expect(splitStatements(MIGRATIONS[0]!.sql).length).toBeGreaterThan(10);
  });

  it("is a no-op on a database migrated by wrangler, and records nothing twice", async () => {
    await ensureMigrated(DB);
    await runMigrations(DB);
    const rows = await DB.prepare("SELECT name, count(*) AS n FROM d1_migrations GROUP BY name").all<{ name: string; n: number }>();
    expect(rows.results.map((r) => [r.name, r.n])).toEqual([
      ["0000_init.sql", 1],
      ["0001_cloudflare_connection.sql", 1],
      ["0002_archive_enabled.sql", 1],
      ["0003_campaign_hidden.sql", 1],
    ]);
  });

  it("builds a brand-new database from scratch", async () => {
    const before = await tables();
    await DB.batch(before.map((t) => DB.prepare(`DROP TABLE IF EXISTS "${t}"`)));
    expect(await tables()).toEqual([]);
    await runMigrations(DB);
    expect(await tables()).toEqual(before);
    await DB.prepare("INSERT INTO settings (key, value) VALUES ('probe', '1')").run();
  });
});

describe("APP_SECRET fallback", () => {
  it("generates one secret on first start, stores it, and reuses it", async () => {
    const { ensureAppSecret, _resetAppSecretCache } = await import("../src/lib/app-secret");
    await runMigrations(DB);
    _resetAppSecretCache();
    const a = { DB, APP_SECRET: "" } as any;
    const b = { DB, APP_SECRET: undefined } as any;
    await ensureAppSecret(a);
    _resetAppSecretCache();
    await ensureAppSecret(b);
    expect(a.APP_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(b.APP_SECRET).toBe(a.APP_SECRET);
    const set = { DB, APP_SECRET: "explicit-secret-0123456789" } as any;
    await ensureAppSecret(set);
    expect(set.APP_SECRET).toBe("explicit-secret-0123456789");
  });
});
