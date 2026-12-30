import { Hono, type Context } from "hono";
import { and, desc, eq } from "drizzle-orm";
import type { Env } from "../env";
import { campaigns, subscribers } from "../db/schema";
import { makeCtx, getBaseUrl } from "../core/context";
import { verifyUnsubscribeToken } from "../core/links";
import { getPublicationBySlug, listPublications, type Publication } from "../core/publications";
import { addSubscriber, confirmSubscriber, findByConfirmToken, unsubscribe } from "../core/subscribers";
import { renderCampaignDocument, fillPlaceholders } from "../core/render";
import { AppError, escapeXml } from "../lib/util";
import { decodeState, relayTarget } from "../core/cloudflare";
import { html, mascot, mascotUrl, messagePage, page, raw } from "../views/layout";
import { button, card, icon, input, linkButton } from "../views/ui";

export const pub = new Hono<{ Bindings: Env }>();

// ---------- signup ----------

function originAllowed(p: Publication, origin: string | undefined, self: string) {
  if (!origin) return true; // server-to-server or plain form post without Origin
  return origin === self || p.allowedOrigins.includes(origin);
}

function corsHeaders(origin: string | undefined, allowed: boolean): Record<string, string> {
  return allowed && origin
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", Vary: "Origin" }
    : {};
}

pub.options("/public/:publication/subscribe", async (c) => {
  const ctx = makeCtx(c.env, "public");
  const p = await getPublicationBySlug(ctx, c.req.param("publication")).catch(() => null);
  const origin = c.req.header("origin");
  const ok = !!p && originAllowed(p, origin, new URL(c.req.url).origin);
  return c.body(null, ok ? 204 : 403, corsHeaders(origin, ok));
});

pub.post("/public/:publication/subscribe", async (c) => {
  const ctx = makeCtx(c.env, "public");
  const origin = c.req.header("origin");
  const self = new URL(c.req.url).origin;
  const p = await getPublicationBySlug(ctx, c.req.param("publication"));
  const allowed = originAllowed(p, origin, self);
  const cors = corsHeaders(origin, allowed);
  const wantsJson = (c.req.header("accept") ?? "").includes("application/json") || (c.req.header("content-type") ?? "").includes("json");

  const reply = (status: number, ok: boolean, message: string) =>
    wantsJson
      ? c.json(ok ? { ok, message } : { error: { code: ok ? "ok" : "rejected", message } }, status as 200, cors)
      : c.html(messagePage(ok ? "Almost there" : "Hmm", html`<p>${message}</p>${p.websiteUrl ? html`<p><a href="${p.websiteUrl}">Back to ${p.name}</a></p>` : ""}`, { brand: p.name }), status as 200);

  if (!allowed) return reply(403, false, "This site isn't allowed to post to this form.");

  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  if (c.env.SIGNUP_LIMITER) {
    const { success } = await c.env.SIGNUP_LIMITER.limit({ key: `${p.id}:${ip}` });
    if (!success) return reply(429, false, "Too many attempts. Try again in a minute.");
  }

  let data: Record<string, unknown> = {};
  const ct = c.req.header("content-type") ?? "";
  if (ct.includes("json")) data = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  else data = Object.fromEntries((await c.req.formData().catch(() => new FormData())).entries());

  // Honeypot: real people never fill the hidden field. Pretend success.
  if (typeof data.website === "string" && data.website.trim()) return reply(200, true, "Check your inbox to confirm.");

  try {
    const tags = typeof data.tags === "string" ? data.tags.split(",") : data.tags;
    const r = await addSubscriber(ctx, p.id, { email: data.email, source: data.source ?? "form", tags });
    const msg = r.status === "active" ? `You're subscribed to ${p.name}.` : `Check your inbox: we sent a link to confirm your subscription to ${p.name}.`;
    return reply(200, true, msg);
  } catch (err) {
    if (err instanceof AppError && err.status === 400) return reply(400, false, "That email address doesn't look right.");
    throw err;
  }
});

// Tiny progressive-enhancement script: <form data-pigeonflare action=".../public/<slug>/subscribe" method="post">
pub.get("/embed.js", (c) => {
  const js = `(()=>{for(const f of document.querySelectorAll("form[data-pigeonflare]")){f.addEventListener("submit",async e=>{e.preventDefault();const out=f.querySelector("[data-pf-message]")||f.appendChild(Object.assign(document.createElement("p"),{className:"pf-message"}));const b=f.querySelector("button");if(b)b.disabled=true;try{const r=await fetch(f.action,{method:"POST",headers:{accept:"application/json"},body:new FormData(f)});const j=await r.json();out.textContent=j.message||(j.error&&j.error.message)||"Done";if(r.ok)f.reset()}catch{out.textContent="Something went wrong. Try again."}if(b)b.disabled=false})}})();`;
  return c.body(js, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" });
});

// ---------- confirm (GET shows a button, POST confirms) ----------

pub.get("/c/:token", async (c) => {
  const ctx = makeCtx(c.env, "public");
  const sub = await findByConfirmToken(ctx, c.req.param("token"));
  if (!sub) {
    return c.html(messagePage("Link expired", html`<p>This confirmation link was already used or has expired. If you're not subscribed yet, sign up again.</p>`), 404);
  }
  return c.html(
    messagePage(
      "Confirm subscription",
      html`<p>Confirm <strong>${sub.email}</strong>?</p>
<form method="post">${button("Yes, subscribe me", { variant: "solid" })}</form>`,
    ),
  );
});

pub.post("/c/:token", async (c) => {
  const ctx = makeCtx(c.env, "public");
  const r = await confirmSubscriber(ctx, c.req.param("token"));
  if (!r) return c.html(messagePage("Link expired", html`<p>This link was already used or has expired.</p>`), 404);
  const back = r.publication.websiteUrl;
  return c.html(
    messagePage(
      "You're in",
      html`<p>Thanks! You'll get <strong>${r.publication.name}</strong> at ${r.subscriber.email}.</p>
${back ? html`<div>${linkButton(back, html`Back to ${r.publication.name}`)}</div>` : ""}`,
      { brand: r.publication.name },
    ),
  );
});

// ---------- unsubscribe (footer link GET shows a button; RFC 8058 one-click POST unsubscribes) ----------

pub.get("/u/test", (c) => c.html(messagePage("Test email", html`<p>This was a test send, so its unsubscribe link doesn't do anything.</p>`)));

async function checkUnsub(c: Context<{ Bindings: Env }>) {
  const id = c.req.param("id")!;
  const ok = await verifyUnsubscribeToken(c.env.APP_SECRET, id, c.req.param("token")!);
  return ok ? id : null;
}

pub.get("/u/:id/:token", async (c) => {
  const id = await checkUnsub(c);
  if (!id) return c.html(messagePage("Invalid link", html`<p>This unsubscribe link isn't valid.</p>`), 400);
  const ctx = makeCtx(c.env, "public");
  const sub = await ctx.db.select().from(subscribers).where(eq(subscribers.id, id)).get();
  if (!sub || sub.status === "unsubscribed") return c.html(messagePage("Unsubscribed", html`<p>You're unsubscribed. You won't get any more emails.</p>`));
  return c.html(
    messagePage(
      "Unsubscribe",
      html`<p>Stop sending emails to <strong>${sub.email}</strong>?</p>
<form method="post"><input type="hidden" name="List-Unsubscribe" value="One-Click">${button("Unsubscribe", { variant: "solid" })}</form>`,
    ),
  );
});

pub.post("/u/:id/:token", async (c) => {
  const id = await checkUnsub(c);
  if (!id) return c.text("invalid link", 400);
  const ctx = makeCtx(c.env, `public`);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const oneClick = form["List-Unsubscribe"] === "One-Click";
  await unsubscribe(ctx, id, { campaignId: c.req.query("c") ?? null, method: oneClick && !c.req.header("referer") ? "one-click" : "link" });
  if (!(c.req.header("accept") ?? "").includes("text/html")) return c.text("unsubscribed", 200);
  return c.html(messagePage("Unsubscribed", html`<p>Done. You won't get any more emails from this newsletter.</p>`));
});

// ---------- public archive ----------

function subscribeForm(p: Publication, base: string, source: string) {
  return html`<form class="pf-subscribe" data-pigeonflare method="post" action="${base}/public/${p.slug}/subscribe">
${input({ type: "email", name: "email", placeholder: "you@example.com", required: true, "aria-label": "Email address", autocomplete: "email" })}
<input type="hidden" name="source" value="${source}">
<div class="hp" aria-hidden="true"><label>Website <input name="website" tabindex="-1" autocomplete="off"></label></div>
${button("Subscribe", { variant: "solid" })}</form><p class="pf-small pf-muted" data-pf-message></p>
<script src="${base}/embed.js" defer></script>`;
}

/**
 * With the archive off, the list goes to the newsletter's website and RSS and the sitemap drop out.
 * Issue pages still open by link, because every email's "View in browser" points at one.
 */
function websiteFor(p: Publication, base: string): string | null {
  if (!p.websiteUrl) return null;
  try {
    const u = new URL(p.websiteUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    // A website set to this same archive would redirect forever.
    if (u.host === new URL(base).host && u.pathname.startsWith("/p/")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const archiveOff = (p: Publication) => messagePage("Not found", html`<p>This newsletter doesn't have a public archive.</p>`, { brand: p.name });

function archiveHeader(p: Publication, base: string) {
  const brand = html`${mascot(30)}<span>${p.name}</span>`;
  if (!p.archiveEnabled) {
    const site = websiteFor(p, base);
    return html`<header class="pf-site-head">${site ? html`<a class="pf-brand" href="${site}">${brand}</a>` : html`<span class="pf-brand">${brand}</span>`}</header>`;
  }
  return html`<header class="pf-site-head"><a class="pf-brand" href="${base}/p/${p.slug}">${brand}</a><span class="pf-spacer"></span>
${linkButton(`${base}/p/${p.slug}/rss.xml`, "RSS", { variant: "ghost", size: "sm", icon: "rss" })}</header>`;
}

const fmtDay = (t: number) => new Date(t).toLocaleDateString("en", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

pub.get("/p/:publication", async (c) => {
  const ctx = makeCtx(c.env, "public");
  const p = await getPublicationBySlug(ctx, c.req.param("publication"));
  const base = await getBaseUrl(ctx);
  if (!p.archiveEnabled) {
    const site = websiteFor(p, base);
    c.header("cache-control", "no-store");
    return site ? c.redirect(site, 302) : c.html(archiveOff(p), 404);
  }
  const issues = await ctx.db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.publicationId, p.id), eq(campaigns.status, "sent"), eq(campaigns.hidden, false)))
    .orderBy(desc(campaigns.sentAt))
    .limit(200)
    .all();
  return c.html(
    page({
      title: `${p.name} — archive`,
      description: p.description || `Past issues of ${p.name}`,
      head: raw(`<link rel="alternate" type="application/rss+xml" title="${escapeXml(p.name)}" href="${base}/p/${p.slug}/rss.xml"><link rel="canonical" href="${base}/p/${p.slug}"><meta property="og:title" content="${escapeXml(p.name)}"><meta property="og:image" content="${base}${mascotUrl(512)}"><meta name="twitter:card" content="summary">`),
      body: html`<div class="pf-site">${archiveHeader(p, base)}<main class="pf-site-main">
<div class="pf-stack" style="gap:8px"><h1>${p.name}</h1>${p.description ? html`<p class="pf-muted" style="font-size:1rem">${p.description}</p>` : ""}</div>
${card({ title: "Subscribe", description: "Get every new issue by email. Unsubscribe in one click.", body: subscribeForm(p, base, "archive") })}
${card({
  title: "Past issues",
  body: issues.length
    ? html`<div class="pf-issues">${issues.map(
        (i) => html`<a class="pf-issue-link" href="${base}/p/${p.slug}/${i.slug}"><strong>${i.subject}</strong>
<span class="pf-small pf-muted">${fmtDay(i.sentAt!)}${i.preheader ? ` · ${i.preheader}` : ""}</span></a>`,
      )}</div>`
    : html`<div><div data-slot="empty"><div data-slot="empty-media" aria-hidden="true">${icon("inbox", 24)}</div><div data-slot="empty-title">No issues yet</div><div data-slot="empty-description">Subscribe to get the first one.</div></div></div>`,
})}
</main></div>`,
    }),
  );
});

pub.get("/p/:publication/rss.xml", async (c) => {
  const ctx = makeCtx(c.env, "public");
  const p = await getPublicationBySlug(ctx, c.req.param("publication"));
  const base = await getBaseUrl(ctx);
  if (!p.archiveEnabled) return c.html(archiveOff(p), 404);
  const issues = await ctx.db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.publicationId, p.id), eq(campaigns.status, "sent"), eq(campaigns.hidden, false)))
    .orderBy(desc(campaigns.sentAt))
    .limit(50)
    .all();
  const items = issues
    .map((i) => {
      const url = `${base}/p/${p.slug}/${i.slug}`;
      return `<item><title>${escapeXml(i.subject)}</title><link>${url}</link><guid isPermaLink="true">${url}</guid><pubDate>${new Date(i.sentAt!).toUTCString()}</pubDate><description><![CDATA[${i.html.replaceAll("]]>", "]]&gt;")}]]></description></item>`;
    })
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>${escapeXml(p.name)}</title><link>${base}/p/${p.slug}</link><atom:link href="${base}/p/${p.slug}/rss.xml" rel="self" type="application/rss+xml"/><description>${escapeXml(p.description || p.name)}</description>${items}</channel></rss>`;
  return c.body(xml, 200, { "content-type": "application/rss+xml; charset=utf-8", "cache-control": "public, max-age=600" });
});

pub.get("/p/:publication/:slug", async (c) => {
  const ctx = makeCtx(c.env, "public");
  const p = await getPublicationBySlug(ctx, c.req.param("publication"));
  const base = await getBaseUrl(ctx);
  const issue = await ctx.db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.publicationId, p.id), eq(campaigns.slug, c.req.param("slug")), eq(campaigns.status, "sent")))
    .get();
  if (!issue) return c.html(messagePage("Not found", html`<p>That issue doesn't exist (yet).</p>${p.archiveEnabled ? html`<p><a href="${base}/p/${p.slug}">All issues</a></p>` : ""}`, { brand: p.name }), 404);

  // Full-document HTML campaigns are shown in a sandboxed frame; Markdown/HTML bodies render inline.
  const isFullDoc = /<html[\s>]/i.test(issue.html);
  const content = isFullDoc
    ? html`<iframe class="pf-preview" sandbox="" srcdoc="${fillPlaceholders(renderCampaignDocument(p, issue), { unsubscribeUrl: "#", archiveUrl: "#" })}"></iframe>`
    : html`<article data-slot="card" class="pf-issue" data-us-scheme="light">${raw(issue.html)}</article>`;
  const firstImg = issue.html.match(/<img [^>]*src="([^"]+)"/)?.[1];
  const url = `${base}/p/${p.slug}/${issue.slug}`;
  const desc = issue.preheader || `An issue of ${p.name}`;
  const head = raw(
    `<link rel="canonical" href="${url}"><meta property="og:type" content="article"><meta property="og:title" content="${escapeXml(issue.subject)}"><meta property="og:description" content="${escapeXml(desc)}"><meta property="og:url" content="${url}">${firstImg ? `<meta property="og:image" content="${firstImg}"><meta name="twitter:card" content="summary_large_image">` : `<meta property="og:image" content="${base}${mascotUrl(512)}"><meta name="twitter:card" content="summary">`}${p.archiveEnabled ? `<link rel="alternate" type="application/rss+xml" href="${base}/p/${p.slug}/rss.xml">` : ""}`,
  );
  return c.html(
    page({
      title: `${issue.subject} — ${p.name}`,
      description: desc,
      noindex: !p.archiveEnabled || issue.hidden,
      head,
      body: html`<div class="pf-site">${archiveHeader(p, base)}<main class="pf-site-main">
<div class="pf-stack" style="gap:8px">${p.archiveEnabled ? html`<a class="pf-back" href="${base}/p/${p.slug}">${icon("arrowLeft", 14)}All issues · ${fmtDay(issue.sentAt!)}</a>` : html`<span class="pf-small pf-muted">${fmtDay(issue.sentAt!)}</span>`}
<h1>${issue.subject}</h1>${issue.preheader ? html`<p class="pf-muted" style="font-size:1rem">${issue.preheader}</p>` : ""}</div>
${content}
${card({ title: html`Get the next issue of ${p.name}`, body: subscribeForm(p, base, `archive:${issue.slug}`) })}
</main></div>`,
    }),
  );
});

pub.get("/sitemap.xml", async (c) => {
  const ctx = makeCtx(c.env, "public");
  const base = await getBaseUrl(ctx);
  const pubs = await listPublications(ctx);
  const urls: string[] = [];
  for (const p of pubs) {
    if (!p.archiveEnabled) continue;
    urls.push(`<url><loc>${base}/p/${p.slug}</loc></url>`);
    const issues = await ctx.db
      .select({ slug: campaigns.slug, sentAt: campaigns.sentAt })
      .from(campaigns)
      .where(and(eq(campaigns.publicationId, p.id), eq(campaigns.status, "sent"), eq(campaigns.hidden, false)))
      .all();
    for (const i of issues) urls.push(`<url><loc>${base}/p/${p.slug}/${i.slug}</loc><lastmod>${new Date(i.sentAt!).toISOString().slice(0, 10)}</lastmod></url>`);
  }
  return c.body(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>`, 200, {
    "content-type": "application/xml; charset=utf-8",
  });
});

pub.get("/robots.txt", async (c) => {
  const base = await getBaseUrl(makeCtx(c.env, "public"));
  return c.text(`User-agent: *\nDisallow: /admin\nDisallow: /u/\nDisallow: /c/\nAllow: /p/\nSitemap: ${base}/sitemap.xml\n`);
});

pub.get("/img/*", async (c) => {
  const key = c.req.path.slice("/img/".length);
  const obj = await c.env.IMAGES.get(decodeURIComponent(key));
  if (!obj) return c.text("not found", 404);
  return c.body(obj.body, 200, {
    "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
    "cache-control": obj.httpMetadata?.cacheControl ?? "public, max-age=86400",
    etag: obj.httpEtag,
  });
});

// ---------- OAuth relay (only when OAUTH_RELAY=1) ----------
// One public "Pigeonflare" OAuth client can serve every self-hosted install: Cloudflare redirects here,
// and this page forwards the code to the install named in `state`. The code is useless without that
// install's PKCE verifier, and the person sees where they're being sent before anything happens.
pub.get("/oauth/relay", async (c) => {
  if (c.env.OAUTH_RELAY !== "1") return c.text("not found", 404);
  const state = decodeState(c.req.query("state"));
  const target = state ? relayTarget(state.r) : null;
  if (!target) return c.html(messagePage("Invalid link", html`<p>This sign-in link isn't valid. Start again from your Pigeonflare dashboard.</p>`), 400);
  const params = new URLSearchParams({ state: c.req.query("state")! });
  for (const k of ["code", "error", "error_description"]) {
    const v = c.req.query(k);
    if (v) params.set(k, v);
  }
  const next = `${target.toString()}?${params}`;
  return c.html(
    messagePage(
      "Finish connecting",
      html`<p>Cloudflare approved the connection. Continue to your Pigeonflare at</p>
<p class="pf-mono" style="word-break:break-all"><strong>${target.host}</strong></p>
<p class="pf-small pf-muted">Only continue if that's your own dashboard.</p>
<div>${linkButton(next, html`Continue to ${target.host}`, { variant: "solid", attrs: { rel: "noreferrer" } })}</div>`,
    ),
    200,
    { "referrer-policy": "no-referrer", "cache-control": "no-store" },
  );
});
