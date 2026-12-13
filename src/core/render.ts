import { Marked, type Tokens } from "marked";
import { escapeHtml } from "../lib/util";

// Markdown -> email-safe HTML. Styles are written inline by the renderer itself
// (no CSS inliner needed), so Gmail/Outlook keep them.

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const S = {
  p: `margin:0 0 16px;font-size:16px;line-height:1.6;color:#1f2328;`,
  h1: `margin:24px 0 12px;font-size:26px;line-height:1.25;font-weight:700;color:#0f1419;`,
  h2: `margin:28px 0 10px;font-size:21px;line-height:1.3;font-weight:700;color:#0f1419;`,
  h3: `margin:22px 0 8px;font-size:17px;line-height:1.35;font-weight:700;color:#0f1419;`,
  a: `color:#e8590c;text-decoration:underline;`,
  img: `display:block;max-width:100%;height:auto;border:0;border-radius:10px;margin:0 0 16px;`,
  ul: `margin:0 0 16px;padding-left:22px;font-size:16px;line-height:1.6;color:#1f2328;`,
  li: `margin:0 0 6px;`,
  blockquote: `margin:0 0 16px;padding:12px 16px;background:#fff4e6;border-radius:8px;color:#5c3d1e;`,
  code: `font-family:SFMono-Regular,Menlo,Consolas,monospace;font-size:14px;background:#f3f4f6;padding:2px 5px;border-radius:4px;`,
  pre: `margin:0 0 16px;padding:14px;background:#f3f4f6;border-radius:8px;overflow:auto;font-size:13px;line-height:1.5;`,
  hr: `border:0;border-top:1px solid #e5e7eb;margin:28px 0;`,
  table: `border-collapse:collapse;width:100%;margin:0 0 16px;font-size:15px;`,
  td: `border:1px solid #e5e7eb;padding:8px 10px;text-align:left;vertical-align:top;`,
};

const marked = new Marked({
  gfm: true,
  renderer: {
    paragraph({ tokens }) {
      const inner = this.parser.parseInline(tokens);
      // A paragraph that is only an image (or a linked image) renders without the <p> wrapper.
      if (/^\s*(<a [^>]*>)?<img [^>]*>(<\/a>)?\s*$/.test(inner)) return inner + "\n";
      return `<p style="${S.p}">${inner}</p>\n`;
    },
    heading({ tokens, depth }) {
      const style = depth === 1 ? S.h1 : depth === 2 ? S.h2 : S.h3;
      const tag = `h${Math.min(depth, 3)}`;
      return `<${tag} style="${style}">${this.parser.parseInline(tokens)}</${tag}>\n`;
    },
    link({ href, title, tokens }) {
      const t = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${escapeHtml(href)}"${t} style="${S.a}">${this.parser.parseInline(tokens)}</a>`;
    },
    image({ href, title, text }) {
      const t = title ? ` title="${escapeHtml(title)}"` : "";
      return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${t} width="560" style="${S.img}">`;
    },
    list(token: Tokens.List) {
      const tag = token.ordered ? "ol" : "ul";
      const items = token.items.map((item) => this.listitem(item)).join("");
      return `<${tag} style="${S.ul}">${items}</${tag}>\n`;
    },
    listitem(item: Tokens.ListItem) {
      return `<li style="${S.li}">${this.parser.parse(item.tokens).replace(/<p style="[^"]*">([\s\S]*?)<\/p>\n?/g, "$1")}</li>`;
    },
    blockquote({ tokens }) {
      const inner = this.parser.parse(tokens).replace(/margin:0 0 16px;/g, "margin:0;");
      return `<div style="${S.blockquote}">${inner}</div>\n`;
    },
    codespan({ text }) {
      return `<code style="${S.code}">${text}</code>`;
    },
    code({ text }) {
      return `<pre style="${S.pre}"><code>${escapeHtml(text)}</code></pre>\n`;
    },
    hr() {
      return `<hr style="${S.hr}">\n`;
    },
    table(token: Tokens.Table) {
      const head = token.header.map((c) => `<th style="${S.td}background:#f9fafb;">${this.parser.parseInline(c.tokens)}</th>`).join("");
      const rows = token.rows
        .map((r) => `<tr>${r.map((c) => `<td style="${S.td}">${this.parser.parseInline(c.tokens)}</td>`).join("")}</tr>`)
        .join("");
      return `<table role="presentation" style="${S.table}"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>\n`;
    },
  },
});

export function markdownToHtml(markdown: string): string {
  return marked.parse(markdown, { async: false }) as string;
}

export interface LayoutInput {
  subject: string;
  preheader: string;
  bodyHtml: string;
  publicationName: string;
  footerAddress: string;
  websiteUrl?: string | null;
}

/** The full email document. `{{unsubscribe_url}}` and `{{archive_url}}` are filled per recipient. */
export function emailLayout(i: LayoutInput): string {
  const pre = escapeHtml(i.preheader);
  const name = escapeHtml(i.publicationName);
  const site = i.websiteUrl ? ` · <a href="${escapeHtml(i.websiteUrl)}" style="color:#6b7280;">${escapeHtml(i.websiteUrl.replace(/^https?:\/\//, ""))}</a>` : "";
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>${escapeHtml(i.subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f5f2;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${pre}${"&#8199;&#65279;&#847; ".repeat(pre ? 30 : 0)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f5f2;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:14px;">
<tr><td style="padding:28px 28px 8px;font-family:${FONT};">
<div style="font-size:13px;font-weight:600;letter-spacing:.02em;color:#6b7280;margin:0 0 18px;">${name}</div>
${i.bodyHtml}
</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;">
<tr><td style="padding:18px 28px;font-family:${FONT};font-size:12px;line-height:1.6;color:#6b7280;text-align:center;">
You're getting this because you subscribed to ${name}${site}.<br>
<a href="{{archive_url}}" style="color:#6b7280;">View in browser</a> · <a href="{{unsubscribe_url}}" style="color:#6b7280;">Unsubscribe</a><br>
${escapeHtml(i.footerAddress)}
</td></tr></table>
</td></tr></table>
</body></html>`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

/** Plain-text part generated from the rendered HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<div style="display:none[^>]*>[\s\S]*?<\/div>/i, "")
    .replace(/<(head|style|script|title)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<img [^>]*alt="([^"]*)"[^>]*>/gi, (_m, alt) => (alt ? `[${alt}]\n` : ""))
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, text) => {
      const t = text.replace(/<[^>]+>/g, "").trim();
      return !t || t === href ? href : `${t} (${href})`;
    })
    .replace(/<\/t[dh]>\s*(?=<t[dh])/gi, " | ")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<(br|hr)[^>]*>/gi, "\n")
    .replace(/<\/(p|h[1-6]|div|tr|table|ul|ol|pre|blockquote)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#?\w+);/g, (m, e) => ENTITIES[e] ?? m)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .trim();
}

export function fillPlaceholders(doc: string, vars: { unsubscribeUrl: string; archiveUrl: string }): string {
  return doc.replaceAll("{{unsubscribe_url}}", vars.unsubscribeUrl).replaceAll("{{archive_url}}", vars.archiveUrl);
}

/** Simple transactional emails (confirmations, sign-in codes). */
export function simpleEmail(opts: { title: string; lines: string[]; button?: { label: string; url: string }; footer: string }) {
  const btn = opts.button
    ? `<p style="margin:24px 0;"><a href="${escapeHtml(opts.button.url)}" style="display:inline-block;background:#e8590c;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px;font-family:${FONT};">${escapeHtml(opts.button.label)}</a></p>`
    : "";
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px 12px;background:#f6f5f2;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:520px;background:#fff;border-radius:14px;"><tr><td style="padding:28px;font-family:${FONT};">
<h1 style="${S.h2}margin-top:0;">${escapeHtml(opts.title)}</h1>
${opts.lines.map((l) => `<p style="${S.p}">${escapeHtml(l)}</p>`).join("")}
${btn}
<p style="margin:16px 0 0;font-size:12px;color:#6b7280;line-height:1.5;">${escapeHtml(opts.footer)}</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [opts.title, "", ...opts.lines, ...(opts.button ? ["", `${opts.button.label}: ${opts.button.url}`] : []), "", opts.footer].join("\n");
  return { html, text };
}

/** Wrap a campaign body in the email layout. A full HTML document is used as-is (with a footer added if it lacks one). */
export function renderCampaignDocument(pub: { name: string; footerAddress: string; websiteUrl: string | null }, c: { subject: string; preheader: string; html: string }): string {
  if (/<html[\s>]/i.test(c.html)) {
    if (c.html.includes("{{unsubscribe_url}}")) return c.html;
    const footer = `<p style="font-size:12px;color:#6b7280;text-align:center;"><a href="{{unsubscribe_url}}">Unsubscribe</a> · ${escapeHtml(pub.footerAddress)}</p>`;
    return c.html.includes("</body>") ? c.html.replace("</body>", `${footer}</body>`) : c.html + footer;
  }
  return emailLayout({
    subject: c.subject,
    preheader: c.preheader,
    bodyHtml: c.html,
    publicationName: pub.name,
    footerAddress: pub.footerAddress,
    websiteUrl: pub.websiteUrl,
  });
}

