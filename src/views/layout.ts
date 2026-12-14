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

// Pigeonflare's own layer on top of @uispace/theme: brand colour, page layout, and the few parts
// the theme has no component for. Plain (unlayered) CSS, so it wins over the theme's layers.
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
.pf-stack{display:grid;gap:16px}.pf-stack-lg{display:grid;gap:28px}
.pf-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.pf-row>form{display:contents}
.pf-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
.pf-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:20px;align-items:start}
@media(max-width:900px){.pf-two,.pf-split{grid-template-columns:1fr}}
.pf-stats{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.pf-stats [data-slot="stat-card"]{width:100%;padding-bottom:16px}
.pf-stat-label{text-transform:capitalize}
/* app shell: the uispace sidebar, full height, beside the page */
.pf-app{display:grid;grid-template-columns:auto minmax(0,1fr);min-height:100dvh}
.pf-app>[data-slot="sidebar"]{position:sticky;top:12px;margin:12px 0 12px 12px;height:calc(100dvh - 24px);grid-template-rows:auto auto 1fr auto}
.pf-app [data-slot="sidebar-brand"] svg{flex:none}
.pf-app [data-slot="sidebar-brand"] b{font-weight:650}
.pf-app [data-slot="sidebar-link"]{text-decoration:none}
.pf-app [data-slot="sidebar-link"][aria-current="page"]{background:var(--us-selected-bg)}
.pf-app [data-slot="sidebar-link"][aria-current="page"] [data-slot="sidebar-icon"]{color:var(--us-primary-ink)}
.pf-pub{padding:0 12px 8px}.pf-pub [data-slot="native-select"]{width:100%}
.pf-pub-name{display:block;padding:7px 10px;border-radius:var(--ui-radius);background:var(--ui-muted);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pf-side-foot{display:grid;gap:8px;padding:12px;border-top:1px solid var(--ui-border)}
.pf-side-foot .pf-who{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pf-side-foot [data-slot="button"]{width:100%;justify-content:flex-start}
.pf-main{padding:32px 36px 72px;max-width:1160px;width:100%}
.pf-main>.pf-stack-lg>[data-slot="alert"]{margin-bottom:-8px}
@media(max-width:860px){
.pf-app{grid-template-columns:1fr}
.pf-app>[data-slot="sidebar"]{position:static;width:auto;height:auto;margin:10px;grid-template-rows:auto}
.pf-app [data-slot="sidebar-nav"]{display:flex;gap:2px;overflow-x:auto;padding-bottom:8px;scrollbar-width:none}
.pf-app [data-slot="sidebar-group"]{display:contents}
.pf-app [data-slot="sidebar-nav"] ul{display:flex;gap:2px}
.pf-app [data-slot="sidebar-label"]{display:none}
.pf-side-foot{grid-template-columns:1fr auto;align-items:center}.pf-side-foot [data-slot="button"]{width:auto}
.pf-main{padding:18px 16px 56px}}
/* page header */
.pf-page-head{display:grid;gap:10px}
.pf-page-row{display:flex;gap:16px;align-items:flex-end;justify-content:space-between;flex-wrap:wrap}
.pf-page-title{display:grid;gap:6px;min-width:0}
.pf-actions{display:flex;gap:8px;flex-wrap:wrap}.pf-actions>form{display:contents}
a.pf-back,.pf-back{display:inline-flex;align-items:center;gap:6px;width:fit-content;color:var(--ui-muted-foreground);text-decoration:none;font-size:.8125rem}
a.pf-back:hover{color:var(--ui-foreground)}
/* cards and tables */
[data-slot="card"]{gap:16px}
[data-slot="card-title"]{font-size:.9375rem;font-weight:600;margin:0}
[data-slot="card-description"]{color:var(--ui-muted-foreground);margin:0}
[data-slot="card"][data-flush]{padding:0;gap:0;overflow:hidden}
[data-slot="card"][data-flush]>[data-slot="card-header"]{padding:20px 20px 14px}
[data-slot="card"][data-flush] [data-slot="table"]{border:0;border-radius:0;box-shadow:none;background:transparent}
.pf-table{overflow-x:auto}
[data-slot="table"] td{vertical-align:middle}
[data-slot="table"] td a:not([data-slot]){color:var(--ui-foreground);font-weight:500;text-decoration:none}
[data-slot="table"] td a:not([data-slot]):hover{color:var(--us-primary-ink);text-decoration:underline}
.pf-num{text-align:end;font-variant-numeric:tabular-nums}
/* forms */
.pf-form{display:grid;gap:16px}
.pf-form [data-slot="input"],.pf-form [data-slot="textarea"],.pf-form [data-slot="native-select"]{width:100%}
[data-slot="input"],[data-slot="textarea"]{font:inherit;color:var(--ui-foreground)}
[data-slot="input"]{height:2.25rem;padding:0 12px;border:1px solid var(--ui-input)}
[data-slot="input"][type="file"]{height:auto;padding:7px 10px}
[data-slot="textarea"]{padding:10px 12px;border:1px solid var(--ui-input);min-height:84px;resize:vertical}
[data-slot="textarea"].pf-editor{min-height:340px;font-family:var(--pf-mono);font-size:.8125rem;line-height:1.6}
:is([data-slot="input"],[data-slot="textarea"],[data-slot="native-select-field"]):focus-visible{outline:none;border-color:var(--ui-ring-border);box-shadow:0 0 0 3px var(--ui-ring)}
[data-slot="native-select-field"]{width:100%}
.pf-check{display:flex;flex-direction:row;gap:10px;align-items:flex-start;cursor:pointer}
.pf-check>span{display:grid;gap:2px}
.pf-check input{margin:2px 0 0;width:16px;height:16px;accent-color:var(--ui-primary);flex:none}
.pf-inline{display:flex;gap:8px;align-items:center}.pf-inline>[data-slot="input"]{flex:1}
.pf-at{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1.4fr);gap:6px;align-items:center}
details[data-slot="card"]>summary{cursor:pointer;font-weight:600;list-style-position:inside}
/* bits the theme has no component for */
.pf-bars{display:flex;align-items:flex-end;gap:6px;height:132px}
.pf-bars .b{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:4px;font-size:.6875rem;color:var(--ui-muted-foreground);font-variant-numeric:tabular-nums}
.pf-bars i{display:block;width:100%;min-height:3px;border-radius:5px 5px 2px 2px;background:color-mix(in oklab,var(--ui-primary) 70%,var(--ui-background))}
.pf-code{padding:12px 14px;border-radius:var(--ui-radius);background:var(--ui-muted);font-family:var(--pf-mono);font-size:.8125rem;line-height:1.6;white-space:pre-wrap;word-break:break-all}
.pf-secret{padding:14px 16px;border-radius:var(--ui-radius);border:1px dashed var(--ui-input);background:var(--us-raised);font-family:var(--pf-mono);font-size:.875rem;word-break:break-all}
.pf-list{margin:0;padding-left:18px;display:grid;gap:4px}
.pf-feed{display:grid}.pf-feed>div{display:grid;grid-template-columns:150px minmax(0,1fr);gap:12px;padding:10px 0;border-top:1px solid var(--ui-border)}
.pf-feed>div:first-child{border-top:0}
iframe.pf-preview{width:100%;height:720px;border:1px solid var(--ui-border);border-radius:calc(var(--ui-radius) + 6px);background:#fff;box-shadow:var(--us-shadow-md)}
.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
/* public pages: archive, issues, confirm and unsubscribe */
.pf-site{max-width:720px;margin:0 auto;padding:0 20px}
.pf-site-head{display:flex;align-items:center;gap:12px;height:64px}
a.pf-brand,.pf-brand{display:flex;align-items:center;gap:9px;font-weight:650;font-size:.9375rem;color:var(--ui-foreground);text-decoration:none}
.pf-spacer{flex:1}
.pf-mascot{flex:none;display:block;border-radius:30%;box-shadow:var(--us-inset),var(--us-shadow-sm)}
.pf-center .pf-mascot-lg{width:56px;height:56px}
.pf-site-main{padding:28px 0 72px;display:grid;gap:28px}
.pf-subscribe{display:flex;gap:8px;flex-wrap:wrap}.pf-subscribe [data-slot="input"]{flex:1;min-width:200px}
.pf-issues{display:grid}
a.pf-issue-link{display:grid;gap:2px;padding:14px 20px;border-top:1px solid var(--ui-border);color:var(--ui-foreground);text-decoration:none}
.pf-issue-link:first-child{border-top:0}
.pf-issue-link:hover{background:color-mix(in oklab,var(--ui-primary) 4%,var(--us-raised))}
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
    body: html`<main class="pf-center"><section data-slot="card"><div class="pf-brand">${mascot(36)}<span>${opts.brand ?? "Pigeonflare"}</span></div>
<header data-slot="card-header"><h1 data-slot="card-title" style="font-size:1.25rem">${title}</h1></header><div data-slot="card-content" class="pf-stack">${inner}</div></section></main>`,
  });
}
