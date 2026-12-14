import { escapeHtml } from "../lib/util";
import { UISPACE_CSS_HASH } from "./uispace.gen";
import { MASCOT_HASH } from "./mascot.gen";

/** Where the flattened @uispace/theme is served (immutable; the hash changes with the theme). */
export const UISPACE_CSS_PATH = `/assets/ui.${UISPACE_CSS_HASH}.css`;

/** Tagged template that escapes interpolations unless they are `raw()` values. */
export class Raw {
  constructor(public value: string) {}
  toString() {
    return this.value;
  }
}
export const raw = (v: string) => new Raw(v);

type Part = string | number | Raw | null | undefined | false | Part[];
function render(v: Part): string {
  if (v === null || v === undefined || v === false) return "";
  if (Array.isArray(v)) return v.map(render).join("");
  if (v instanceof Raw) return v.value;
  return escapeHtml(v);
}
export function html(strings: TemplateStringsArray, ...values: Part[]): Raw {
  let out = "";
  strings.forEach((s, i) => {
    out += s + (i < values.length ? render(values[i]!) : "");
  });
  return new Raw(out);
}

/** The mascot (the envelope pigeon), served by the Worker from src/views/mascot.gen.ts. */
export const mascotUrl = (size: 32 | 96 | 180 | 512) => `/assets/mascot-${size}.${MASCOT_HASH}.png`;
export const mascot = (px = 28) => raw(`<img class="pf-mascot" src="${mascotUrl(96)}" width="${px}" height="${px}" alt="" aria-hidden="true">`);
/** Kept for older imports: the mascot at its usual brand size. */
export const PIGEON = mascot(28);

// Pigeonflare's layer over @uispace/theme for the public pages: brand colour and page layout only.
// Plain (unlayered) CSS, so it wins over the theme's layers. The dashboard has its own (app/).
const APP_CSS = `
:where(:root,[data-us-scheme]){
--ui-primary:light-dark(oklch(0.56 0.19 41),oklch(0.72 0.16 52));
--ui-primary-foreground:light-dark(oklch(0.99 0.01 60),oklch(0.2 0.05 45));
--ui-ring:light-dark(oklch(0.56 0.19 41 / 0.22),oklch(0.72 0.16 52 / 0.32));
--ui-ring-border:light-dark(oklch(0.56 0.19 41 / 0.7),oklch(0.72 0.16 52 / 0.8));
--pf-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--ui-background);color:var(--ui-foreground);font-family:var(--ui-font-sans);font-size:var(--ui-font-size);line-height:var(--ui-line-height);-webkit-font-smoothing:antialiased}
a:not([data-slot]){color:var(--us-primary-ink);text-underline-offset:3px}
a:not([data-slot]):hover{text-decoration-thickness:2px}
a[data-slot="button"]{text-decoration:none}
h1{font-size:1.625rem;line-height:1.2;letter-spacing:-.02em;margin:0;font-weight:650}
h2{font-size:1rem;margin:0;font-weight:600}
p{margin:0}
code,.pf-mono{font-family:var(--pf-mono);font-size:.8125rem}
:not(pre)>code{padding:1px 5px;border-radius:6px;background:var(--ui-muted)}
pre{margin:0}
.pf-muted{color:var(--ui-muted-foreground)}.pf-small{font-size:.8125rem}
.pf-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.pf-row>form{display:contents}
iframe.pf-preview{width:100%;height:720px;border:1px solid var(--ui-border);border-radius:calc(var(--ui-radius) + 6px);background:#fff;box-shadow:var(--us-shadow-md)}
.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
/* public pages: archive, issues, confirm and unsubscribe */
.pf-site{max-width:720px;margin:0 auto;padding:0 20px}
.pf-site-head{display:flex;align-items:center;gap:12px;height:64px}
a.pf-brand,.pf-brand{display:flex;align-items:center;gap:9px;font-weight:650;font-size:.9375rem;color:var(--ui-foreground);text-decoration:none}
.pf-spacer{flex:1}
.pf-mascot{flex:none;display:block;border-radius:30%;box-shadow:var(--us-inset),var(--us-shadow-sm)}
.pf-site-main{padding:28px 0 72px;display:grid;gap:28px}
.pf-subscribe{display:flex;gap:8px;flex-wrap:wrap}.pf-subscribe [data-slot="input"]{flex:1;min-width:200px}
.pf-issues{display:grid}
a.pf-issue-link{display:grid;gap:2px;padding:12px 10px;margin:0 -10px;border-radius:var(--ui-radius);border-top:1px solid var(--ui-border);color:var(--ui-foreground);text-decoration:none}
.pf-issue-link:first-child{border-top:0}
.pf-issue-link:hover+.pf-issue-link{border-top-color:transparent}
.pf-issue-link:hover{background:var(--us-selected-bg);border-top-color:transparent}
.pf-issue{padding:28px;color:var(--ui-foreground);line-height:1.65;font-size:1rem}
.pf-issue img{max-width:100%;height:auto;border-radius:8px}
.pf-issue :is(p,ul,ol,blockquote,pre,table){margin:0 0 1em}
.pf-issue :is(h1,h2,h3){margin:1.4em 0 .5em;line-height:1.25}
.pf-center{min-height:100dvh;display:grid;place-items:center;padding:24px}
.pf-center>[data-slot="card"]{width:min(100%,440px)}
.pf-center .pf-brand{margin-bottom:4px}
`;

export function page(opts: { title: string; body: Raw; head?: Raw; description?: string; noindex?: boolean }) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
${opts.description ? `<meta name="description" content="${escapeHtml(opts.description)}">` : ""}
${opts.noindex ? `<meta name="robots" content="noindex">` : ""}
<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" type="image/png" href="${mascotUrl(96)}"><link rel="apple-touch-icon" href="${mascotUrl(180)}">
<meta name="color-scheme" content="light dark">
<link rel="stylesheet" href="${UISPACE_CSS_PATH}"><style>${APP_CSS}</style>${opts.head?.value ?? ""}</head><body>${opts.body.value}</body></html>`;
}

/** A small centred card, used for confirm / unsubscribe / login pages. */
export function messagePage(title: string, inner: Raw, opts: { noindex?: boolean; brand?: string } = {}) {
  return page({
    title,
    noindex: opts.noindex ?? true,
    body: html`<main class="pf-center"><section data-slot="card"><div class="pf-brand">${mascot(36)}${(opts.brand ?? "Pigeonflare") !== title ? html`<span>${opts.brand ?? "Pigeonflare"}</span>` : ""}</div>
<header data-slot="card-header"><h1 data-slot="card-title" style="font-size:1.25rem">${title}</h1></header><div data-slot="card-content" class="pf-stack">${inner}</div></section></main>`,
  });
}
