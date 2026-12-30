import { afterEach, describe, expect, it, vi } from "vitest";
import { api, captureEmail, captureQueue, fetchWorker, seedActive, setupPublication, testEnv } from "./helpers";
import { makeSession } from "../src/core/auth";
import { getPublication, updatePublication } from "../src/core/publications";
import { createCampaign, getCampaign, scheduleCampaign } from "../src/core/campaigns";
import { handleQueueMessage } from "../src/core/sending";
import { htmlToText, markdownToHtml } from "../src/core/render";

afterEach(() => vi.restoreAllMocks());

describe("rendering", () => {
  it("renders Markdown with inline styles and escapes nothing it shouldn't", () => {
    const html = markdownToHtml("## Tools\n\n![Cover](https://x.test/a.png)\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> tip");
    expect(html).toMatch(/<h2 style="[^"]+">Tools<\/h2>/);
    expect(html).toMatch(/<img src="https:\/\/x.test\/a.png" alt="Cover" width="560" style=/);
    expect(html).not.toMatch(/<p[^>]*><img/);
    expect(html).toContain("<table");
    expect(htmlToText(html)).toContain("[Cover]");
  });
});

describe("uispace theme", () => {
  it("serves the flattened theme that every page links to, cached by hash", async () => {
    const { UISPACE_CSS_PATH } = await import("../src/views/layout");
    const page = await (await fetchWorker("/")).text();
    expect(page).toContain(`<link rel="stylesheet" href="${UISPACE_CSS_PATH}">`);
    const css = await fetchWorker(UISPACE_CSS_PATH);
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(css.headers.get("cache-control")).toContain("immutable");
    const text = await css.text();
    expect(text).toContain('[data-slot="button"]');
    expect(text).not.toContain("@import");
    const old = await fetchWorker("/assets/ui.0000000000.css");
    expect(old.status).toBe(200);
    expect(old.headers.get("cache-control")).not.toContain("immutable");
  });
});

describe("mascot", () => {
  it("serves the mascot PNGs and favicon that pages link to", async () => {
    const { mascotUrl } = await import("../src/views/layout");
    const page = await (await fetchWorker("/")).text();
    expect(page).toContain(`src="${mascotUrl(96)}"`);
    const png = await fetchWorker(mascotUrl(96));
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("cache-control")).toContain("immutable");
    expect([...new Uint8Array(await png.arrayBuffer()).slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    expect((await fetchWorker("/favicon.ico")).headers.get("content-type")).toBe("image/x-icon");
    expect((await fetchWorker(mascotUrl(96).replace("96", "77"))).status).toBe(404);
  });
});

describe("public archive", () => {
  it("lists sent issues, renders an issue with OG tags, and serves RSS + sitemap", async () => {
    const { ctx, pub } = await setupPublication();
    await seedActive(ctx, pub.id, 2);
    const q = captureQueue();
    captureEmail();
    const c = await createCampaign(ctx, pub.id, { subject: "Issue <one>", preheader: "Five new tools", markdown: "![Hero](https://aigamevault.com/h.png)\n\nHello" });
    const draft = await createCampaign(ctx, pub.id, { subject: "Secret draft", markdown: "shh" });
    await scheduleCampaign(ctx, pub.id, c.id, { now: true });
    while (q.length) await handleQueueMessage(ctx, q.shift()!, 1);

    const list = await (await fetchWorker(`/p/${pub.slug}`)).text();
    expect(list).toContain("Issue &lt;one&gt;");
    expect(list).not.toContain("Secret draft");
    expect(list).toContain(`action="https://pigeonflare.test/public/${pub.slug}/subscribe"`);

    const issue = await fetchWorker(`/p/${pub.slug}/${c.slug}`);
    expect(issue.status).toBe(200);
    const page = await issue.text();
    expect(page).toContain('property="og:image" content="https://aigamevault.com/h.png"');
    expect(page).toContain('name="viewport"');
    expect(page).not.toContain("{{unsubscribe_url}}");

    expect((await fetchWorker(`/p/${pub.slug}/${draft.slug}`)).status).toBe(404);

    const rss = await fetchWorker(`/p/${pub.slug}/rss.xml`);
    expect(rss.headers.get("content-type")).toContain("rss+xml");
    expect(await rss.text()).toContain(`<link>https://pigeonflare.test/p/${pub.slug}/${c.slug}</link>`);

    const sitemap = await (await fetchWorker("/sitemap.xml")).text();
    expect(sitemap).toContain(`/p/${pub.slug}/${c.slug}</loc>`);
  });

  it("hides a single campaign from the list, RSS and sitemap, but not from its own link", async () => {
    const { ctx, pub, key } = await setupPublication();
    await seedActive(ctx, pub.id, 1);
    const q = captureQueue();
    captureEmail();
    const shown = await createCampaign(ctx, pub.id, { subject: "Shown issue", markdown: "Hello" });
    const c = await createCampaign(ctx, pub.id, { subject: "Hidden issue", markdown: "Hello" });
    const cookie = `pf_session=${await makeSession(testEnv.APP_SECRET, "owner@example.com")}; pf_pub=${pub.id}`;
    const setHidden = async (hidden: unknown, id = c.id) =>
      (await fetchWorker(`/admin/api/campaigns/${id}/visibility`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: "https://pigeonflare.test" }, body: JSON.stringify({ hidden }) })).status;
    const listed = async (slug: string) => {
      const [list, rss, sitemap] = await Promise.all([`/p/${pub.slug}`, `/p/${pub.slug}/rss.xml`, "/sitemap.xml"].map(async (u) => (await fetchWorker(u)).text()));
      return [list, rss, sitemap].map((t) => t!.includes(`/p/${pub.slug}/${slug}`));
    };

    // Can be set before sending, and sticks once sent.
    expect(await setHidden(true)).toBe(200);
    for (const x of [shown, c]) await scheduleCampaign(ctx, pub.id, x.id, { now: true });
    while (q.length) await handleQueueMessage(ctx, q.shift()!, 1);
    expect((await getCampaign(ctx, pub.id, c.id)).status).toBe("sent");
    expect(await listed(c.slug)).toEqual([false, false, false]);
    expect(await listed(shown.slug)).toEqual([true, true, true]);

    const issue = await fetchWorker(`/p/${pub.slug}/${c.slug}`);
    expect(issue.status).toBe(200);
    expect(await issue.text()).toContain('<meta name="robots" content="noindex">');
    expect(await (await fetchWorker(`/p/${pub.slug}/${shown.slug}`)).text()).not.toContain("noindex");
    const viaApi = (await (await api("/v1/campaigns", key)).json()) as { data: { id: string; hidden: boolean }[] };
    expect(viaApi.data.find((x) => x.id === c.id)!.hidden).toBe(true);

    expect(await setHidden("yes")).toBe(400);
    const other = await setupPublication();
    const foreign = await createCampaign(other.ctx, other.pub.id, { subject: "Not yours", markdown: "x" });
    expect(await setHidden(true, foreign.id)).toBe(404);

    expect(await setHidden(false)).toBe(200);
    expect(await listed(c.slug)).toEqual([true, true, true]);
  });

  it("when turned off, redirects the list to the website and keeps issues reachable only by link", async () => {
    const { ctx, pub } = await setupPublication();
    const other = await setupPublication();
    await seedActive(ctx, pub.id, 1);
    const q = captureQueue();
    const mail = captureEmail();
    const c = await createCampaign(ctx, pub.id, { subject: "Quiet issue", markdown: "Hello" });
    await updatePublication(ctx, pub.id, { archiveEnabled: false });
    await scheduleCampaign(ctx, pub.id, c.id, { now: true });
    while (q.length) await handleQueueMessage(ctx, q.shift()!, 1);
    const get = (path: string) => fetchWorker(path, { redirect: "manual" });

    const list = await get(`/p/${pub.slug}`);
    expect(list.status).toBe(302);
    expect(list.headers.get("location")).toBe("https://aigamevault.com/");
    expect(list.headers.get("cache-control")).toBe("no-store");
    expect((await get(`/p/${pub.slug}/rss.xml`)).status).toBe(404);

    // The email's "View in browser" link still opens, without leading back to the archive.
    expect(mail.sent[0]!.html).toContain(`/p/${pub.slug}/${c.slug}`);
    const issue = await get(`/p/${pub.slug}/${c.slug}`);
    expect(issue.status).toBe(200);
    const page = await issue.text();
    expect(page).toContain('<meta name="robots" content="noindex">');
    expect(page).not.toContain("rss.xml");
    expect(page).not.toContain(`href="https://pigeonflare.test/p/${pub.slug}"`);

    const sitemap = await (await get("/sitemap.xml")).text();
    expect(sitemap).not.toContain(`/p/${pub.slug}`);
    expect(sitemap).toContain(`/p/${other.pub.slug}</loc>`);

    // No website, or one that points back at the archive: not found instead of a redirect loop.
    for (const websiteUrl of [null, `https://pigeonflare.test/p/${pub.slug}`]) {
      await updatePublication(ctx, pub.id, { websiteUrl });
      expect((await get(`/p/${pub.slug}`)).status).toBe(404);
    }

    // Saving settings without the field leaves it off; turning it on brings everything back.
    const cookie = `pf_session=${await makeSession(testEnv.APP_SECRET, "owner@example.com")}; pf_pub=${pub.id}`;
    const save = (extra: object) =>
      fetchWorker("/admin/api/settings", {
        method: "PUT",
        headers: { cookie, "content-type": "application/json", origin: "https://pigeonflare.test" },
        body: JSON.stringify({ name: pub.name, fromEmail: pub.fromEmail, footerAddress: pub.footerAddress, ...extra }),
      });
    expect((await save({})).status).toBe(200);
    expect((await getPublication(ctx, pub.id)).archiveEnabled).toBe(false);
    expect((await save({ archiveEnabled: true })).status).toBe(200);
    expect((await get(`/p/${pub.slug}`)).status).toBe(200);
    expect((await get(`/p/${pub.slug}/rss.xml`)).status).toBe(200);
  });
});

describe("admin sign-in", () => {
  it("emails a code only to admin addresses, then signs in with a cookie (JSON API)", async () => {
    await setupPublication();
    const mail = captureEmail();
    const json = (data: unknown, headers: Record<string, string> = {}) => ({ method: "POST", body: JSON.stringify(data), headers: { "content-type": "application/json", ...headers } });

    expect(await (await fetchWorker("/admin/api/session")).json()).toEqual({ signedIn: false });
    expect((await fetchWorker("/admin/api/overview")).status).toBe(401);

    await fetchWorker("/admin/api/login", json({ email: "stranger@example.com" }));
    expect(mail.sent).toHaveLength(0);

    await fetchWorker("/admin/api/login", json({ email: "Owner@Example.com" }));
    expect(mail.sent).toHaveLength(1);
    const code = mail.sent[0]!.subject.match(/(\d{6})/)![1]!;

    const bad = await fetchWorker("/admin/api/login/verify", json({ email: "owner@example.com", code: code === "000000" ? "111111" : "000000" }));
    expect(bad.status).toBe(400);
    expect(bad.headers.get("set-cookie")).toBeNull();

    const ok = await fetchWorker("/admin/api/login/verify", json({ email: "owner@example.com", code }));
    const cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
    expect(cookie).toMatch(/^pf_session=/);

    const session = (await (await fetchWorker("/admin/api/session", { headers: { cookie } })).json()) as { signedIn: boolean; email: string; publication: { slug: string } };
    expect(session.signedIn).toBe(true);
    expect(session.email).toBe("owner@example.com");

    for (const path of ["/overview", "/subscribers", "/campaigns", "/keys", "/settings", "/cloudflare"]) {
      expect((await fetchWorker(`/admin/api${path}`, { headers: { cookie } })).status, path).toBe(200);
    }
    const overview = (await (await fetchWorker("/admin/api/overview", { headers: { cookie } })).json()) as { stats: { growthByWeek: unknown[] } };
    expect(overview.stats.growthByWeek).toHaveLength(12);

    // CSRF: writes from another origin are refused.
    const csrf = await fetchWorker("/admin/api/keys", json({ name: "x", scopes: ["read"] }, { cookie, origin: "https://evil.example" }));
    expect(csrf.status).toBe(403);

    // A key made in the dashboard is shown once, never listed with its hash.
    const made = (await (await fetchWorker("/admin/api/keys", json({ name: "site", scopes: ["read"] }, { cookie }))).json()) as { key: string };
    expect(made.key).toMatch(/^pf_/);
    const keys = JSON.stringify(await (await fetchWorker("/admin/api/keys", { headers: { cookie } })).json());
    expect(keys).not.toContain(made.key);
    expect(keys).not.toContain('"hash"');

    // A used code can't be reused, but sending it again from a signed-in browser is fine.
    expect((await fetchWorker("/admin/api/login/verify", json({ email: "owner@example.com", code }))).status).toBe(400);
    expect((await fetchWorker("/admin/api/login/verify", json({ email: "owner@example.com", code }, { cookie }))).status).toBe(200);
  });
});

describe("dashboard SPA", () => {
  it("serves index.html for app routes and hashed files from the build", async () => {
    for (const path of ["/admin", "/admin/", "/admin/login", "/admin/campaigns/cmp_x"]) {
      const res = await fetchWorker(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("cache-control"), path).toBe("no-cache");
      const html = await res.text();
      expect(html, path).toContain('<div id="app"></div>');
      expect(html).toMatch(/src="\/admin\/assets\/index-[\w-]+\.js"/);
    }
    const index = await (await fetchWorker("/admin")).text();
    const js = index.match(/src="(\/admin\/assets\/index-[\w-]+\.js)"/)![1]!;
    const asset = await fetchWorker(js);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect((await fetchWorker("/admin/api/nope", { headers: {} })).status).toBe(401);
  });
});
