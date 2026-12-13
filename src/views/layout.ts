import { escapeHtml } from "../lib/util";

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

export const PIGEON = raw(`<svg class="pigeon" viewBox="0 0 64 64" width="28" height="28" aria-hidden="true">
<ellipse cx="30" cy="40" rx="20" ry="14" fill="#8a94a6"/>
<path d="M14 42c6-10 18-12 28-6-6 8-18 11-28 6z" fill="#6b7489"/>
<circle cx="44" cy="22" r="10" fill="#9aa4b5"/>
<path d="M40 30c4 3 8 5 10 10-6 0-10-3-12-6z" fill="#4fb3a1"/>
<path d="M53 21l8 3-8 3z" fill="#f08c00"/>
<circle cx="46" cy="20" r="2.4" fill="#fff"/><circle cx="46.6" cy="20" r="1.3" fill="#1f2328"/>
<path d="M24 53l-2 6M32 54l1 6" stroke="#f08c00" stroke-width="2.4" stroke-linecap="round"/>
</svg>`);

const CSS = `
:root{--bg:#f6f5f2;--card:#fff;--ink:#1f2328;--muted:#667085;--line:#e7e5e0;--brand:#e8590c;--brand-tint:#fff1e6;--ok:#2b8a3e;--ok-tint:#ebfbee;--warn:#b54708;--warn-tint:#fffaeb;--bad:#c92a2a;--bad-tint:#fff5f5;--radius:12px;
font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:var(--bg)}
*{box-sizing:border-box}body{margin:0;line-height:1.5}a{color:var(--brand)}
.wrap{max-width:1080px;margin:0 auto;padding:0 20px}.narrow{max-width:680px}
header.top{background:var(--card);border-bottom:1px solid var(--line)}
header.top .wrap{display:flex;align-items:center;gap:18px;height:60px}
.brand{display:flex;align-items:center;gap:8px;font-weight:700;text-decoration:none;color:var(--ink);font-size:17px}
nav.tabs{display:flex;gap:4px;margin-left:8px;flex-wrap:wrap}
nav.tabs a{padding:7px 12px;border-radius:8px;text-decoration:none;color:var(--muted);font-weight:500;font-size:14px}
nav.tabs a:hover{background:#f2f1ee;color:var(--ink)}
nav.tabs a.on{background:var(--brand-tint);color:var(--brand)}
.spacer{flex:1}.muted{color:var(--muted)}.small{font-size:13px}
main{padding:28px 0 60px}
h1{font-size:26px;margin:0 0 6px;letter-spacing:-.01em}h2{font-size:18px;margin:28px 0 12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:20px}
.grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.stat .n{font-size:28px;font-weight:700;letter-spacing:-.02em}.stat .l{color:var(--muted);font-size:13px}
table.list{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);overflow:hidden}
table.list th,table.list td{text-align:left;padding:10px 14px;border-bottom:1px solid var(--line);font-size:14px;vertical-align:top}
table.list th{background:#faf9f7;color:var(--muted);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
table.list tr:last-child td{border-bottom:0}
.pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600;background:#f2f1ee;color:var(--muted)}
.pill.active,.pill.sent{background:var(--ok-tint);color:var(--ok)}
.pill.pending,.pill.scheduled,.pill.sending,.pill.queued{background:var(--warn-tint);color:var(--warn)}
.pill.bounced,.pill.complained,.pill.failed,.pill.paused,.pill.cancelled{background:var(--bad-tint);color:var(--bad)}
.pill.draft{background:#eef2ff;color:#4338ca}
form.stack{display:grid;gap:14px}label{display:grid;gap:5px;font-weight:600;font-size:14px}
label .hint{font-weight:400;color:var(--muted);font-size:13px}
input[type=text],input[type=email],input[type=url],input[type=datetime-local],input[type=search],input:not([type]),textarea,select{width:100%;font:inherit;font-weight:400;padding:9px 11px;border:1px solid #d6d3cc;border-radius:9px;background:#fff;color:var(--ink)}
textarea{min-height:320px;font-family:SFMono-Regular,Menlo,Consolas,monospace;font-size:13.5px;line-height:1.55}
input:focus,textarea:focus,select:focus{outline:2px solid #ffc9a3;border-color:var(--brand)}
.check{display:flex;gap:8px;align-items:flex-start;font-weight:500}
.btn{display:inline-flex;align-items:center;gap:6px;font:inherit;font-weight:600;font-size:14px;padding:9px 15px;border-radius:9px;border:1px solid transparent;background:var(--brand);color:#fff;cursor:pointer;text-decoration:none}
.btn:hover{filter:brightness(.95)}.btn.ghost{background:#fff;color:var(--ink);border-color:#d6d3cc}
.btn.danger{background:var(--bad-tint);color:var(--bad)}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.between{justify-content:space-between}
.notice{padding:12px 14px;border-radius:10px;background:var(--brand-tint);color:#7a3410;margin:0 0 16px}
.notice.ok{background:var(--ok-tint);color:var(--ok)}.notice.bad{background:var(--bad-tint);color:var(--bad)}
code,.mono{font-family:SFMono-Regular,Menlo,Consolas,monospace;font-size:13px}
.keybox{font-family:SFMono-Regular,Menlo,monospace;background:#1f2328;color:#fff;padding:12px 14px;border-radius:9px;word-break:break-all}
.two{display:grid;grid-template-columns:1fr 1fr;gap:18px}@media(max-width:860px){.two{grid-template-columns:1fr}}
iframe.preview{width:100%;height:640px;border:1px solid var(--line);border-radius:var(--radius);background:#f6f5f2}
.bars{display:flex;align-items:flex-end;gap:6px;height:120px;padding-top:8px}
.bars .b{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:4px;font-size:11px;color:var(--muted)}
.bars .b i{display:block;width:100%;background:#ffd8bf;border-radius:5px 5px 2px 2px;min-height:2px}
.archive-item{display:block;padding:16px 18px;text-decoration:none;color:var(--ink);border-bottom:1px solid var(--line)}
.archive-item:hover{background:#faf9f7}.archive-item:last-child{border-bottom:0}
.subscribe{display:flex;gap:8px;flex-wrap:wrap}.subscribe input[type=email]{flex:1;min-width:200px}
.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.center{min-height:80vh;display:grid;place-items:center}
.issue{background:#fff;border:1px solid var(--line);border-radius:var(--radius);padding:28px;overflow:hidden}
.issue img{max-width:100%;height:auto}
`;

export function page(opts: { title: string; body: Raw; head?: Raw; description?: string; noindex?: boolean }) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
${opts.description ? `<meta name="description" content="${escapeHtml(opts.description)}">` : ""}
${opts.noindex ? `<meta name="robots" content="noindex">` : ""}
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(PIGEON.value)}">
<style>${CSS}</style>${opts.head?.value ?? ""}</head><body>${opts.body.value}</body></html>`;
}

/** A small centred card, used for confirm / unsubscribe / login pages. */
export function messagePage(title: string, inner: Raw, opts: { noindex?: boolean } = { noindex: true }) {
  return page({
    title,
    noindex: opts.noindex,
    body: html`<div class="center"><div class="wrap narrow"><div class="card" style="max-width:460px;margin:0 auto">
<div class="brand" style="margin-bottom:14px">${PIGEON}<span>${title}</span></div>${inner}</div></div></div>`,
  });
}
