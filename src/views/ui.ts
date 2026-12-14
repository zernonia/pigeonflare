// uispace components as server-rendered markup. The look comes from @uispace/theme (served as
// /assets/ui.<hash>.css); these helpers only write the data-slot markup the theme styles.
import { html, raw, type Raw } from "./layout";

type Part = Parameters<typeof html>[1];
type Attrs = Record<string, string | number | boolean | null | undefined>;

function attrs(a: Attrs = {}) {
  return raw(
    Object.entries(a)
      .filter(([, v]) => v !== false && v !== null && v !== undefined)
      .map(([k, v]) => (v === true ? ` ${k}` : html` ${raw(k)}="${String(v)}"`.value))
      .join(""),
  );
}

// ---------- icons (Lucide shapes, 24px grid, stroke follows currentColor) ----------

const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v5h1"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  rss: '<path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 21v-5h5"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
} as const;
export type IconName = keyof typeof ICONS;

export const icon = (name: IconName, size = 16) =>
  raw(`<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`);

// ---------- buttons ----------

export type ButtonVariant = "default" | "solid" | "secondary" | "soft" | "outline" | "ghost" | "link" | "destructive" | "destructive-soft";
type ButtonOpts = { variant?: ButtonVariant; size?: "sm" | "lg"; icon?: IconName; attrs?: Attrs };

const btnInner = (label: Part, o: ButtonOpts) => html`${o.icon ? icon(o.icon) : ""}${label}`;
const btnAttrs = (o: ButtonOpts) => ({ "data-slot": "button", "data-variant": o.variant && o.variant !== "default" ? o.variant : null, "data-size": o.size ?? null });

export const button = (label: Part, o: ButtonOpts & { type?: "submit" | "button" } = {}) =>
  html`<button${attrs({ ...btnAttrs(o), type: o.type ?? "submit", ...o.attrs })}>${btnInner(label, o)}</button>`;

export const linkButton = (href: string, label: Part, o: ButtonOpts = {}) =>
  html`<a${attrs({ ...btnAttrs(o), href, ...o.attrs })}>${btnInner(label, o)}</a>`;

/** A one-button POST form, with an optional confirm() before it submits. */
export const actionButton = (action: string, label: Part, o: ButtonOpts & { confirm?: string; hidden?: Record<string, string> } = {}) =>
  html`<form method="post" action="${action}"${o.confirm ? html` onsubmit="return confirm(${JSON.stringify(o.confirm)})"` : ""}>${Object.entries(o.hidden ?? {}).map(
    ([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`,
  )}${button(label, o)}</form>`;

// ---------- form controls ----------

export const input = (a: Attrs) => html`<input${attrs({ "data-slot": "input", type: "text", ...a })}>`;
export const textarea = (a: Attrs, value = "") => html`<textarea${attrs({ "data-slot": "textarea", ...a })}>${value}</textarea>`;

export const select = (a: Attrs, options: { value: string; label?: string; selected?: boolean }[]) =>
  html`<span data-slot="native-select"><select${attrs({ "data-slot": "native-select-field", ...a })}>${options.map(
    (o) => html`<option value="${o.value}"${o.selected ? raw(" selected") : ""}>${o.label ?? o.value}</option>`,
  )}</select></span>`;

/** A labelled field: label, control, then a muted description under it. */
export const field = (label: Part, control: Raw, hint?: Part) =>
  html`<label data-slot="field"><span data-slot="field-label">${label}</span>${control}${hint ? html`<span data-slot="field-description">${hint}</span>` : ""}</label>`;

/** A checkbox (or radio) with its label beside it. */
export const check = (a: Attrs, label: Part, hint?: Part) =>
  html`<label data-slot="field" data-orientation="horizontal" class="pf-check"><input${attrs({ type: "checkbox", ...a })}><span><span data-slot="field-label">${label}</span>${
    hint ? html`<span data-slot="field-description">${hint}</span>` : ""
  }</span></label>`;

// ---------- display ----------

export const card = (o: { title?: Part; description?: Part; action?: Raw; body?: Part; flush?: boolean; attrs?: Attrs }) =>
  html`<section${attrs({ "data-slot": "card", "data-flush": o.flush ? "" : null, ...o.attrs })}>${
    o.title || o.description || o.action
      ? html`<header data-slot="card-header">${o.title ? html`<h2 data-slot="card-title">${o.title}</h2>` : ""}${
          o.description ? html`<p data-slot="card-description">${o.description}</p>` : ""
        }${o.action ? html`<div data-slot="card-action">${o.action}</div>` : ""}</header>`
      : ""
  }${o.body !== undefined ? html`<div data-slot="card-content">${o.body}</div>` : ""}</section>`;

export type BadgeVariant = "default" | "outline" | "solid" | "success" | "warning" | "destructive";
export const badge = (label: Part, variant: BadgeVariant = "default") =>
  html`<span data-slot="badge"${variant !== "default" ? html` data-variant="${variant}"` : ""}>${label}</span>`;

const STATUS_TONE: Record<string, BadgeVariant> = {
  active: "success",
  sent: "success",
  connected: "success",
  ready: "success",
  pending: "warning",
  queued: "warning",
  scheduled: "warning",
  sending: "warning",
  "not enabled": "warning",
  bounced: "destructive",
  complained: "destructive",
  failed: "destructive",
  paused: "destructive",
  cancelled: "destructive",
  revoked: "destructive",
  draft: "outline",
  unsubscribed: "default",
};
/** A status word as a badge, coloured by what it means. */
export const statusBadge = (status: string) => badge(status, STATUS_TONE[status] ?? "default");

export type AlertVariant = "default" | "info" | "success" | "warning" | "destructive";
const ALERT_ICON: Record<AlertVariant, IconName> = { default: "info", info: "info", success: "check", warning: "alert", destructive: "alert" };
export const alert = (variant: AlertVariant, body: Part, title?: Part) =>
  html`<div data-slot="alert" data-variant="${variant}" role="${variant === "destructive" ? "alert" : "status"}"><span data-slot="alert-icon" aria-hidden="true">${icon(ALERT_ICON[variant])}</span>${
    title ? html`<div data-slot="alert-title">${title}</div>` : ""
  }<div data-slot="alert-description">${body}</div></div>`;

export const stat = (label: Part, value: Part, tone?: "good" | "bad") =>
  html`<article data-slot="stat-card"${tone ? html` data-tone="${tone}"` : ""}><p data-slot="stat-card-label">${label}</p><p data-slot="stat-card-value">${value}</p></article>`;

export const empty = (o: { icon: IconName; title: Part; body?: Part; actions?: Raw }) =>
  html`<div data-slot="empty"><div data-slot="empty-media" aria-hidden="true">${icon(o.icon, 24)}</div><div data-slot="empty-title">${o.title}</div>${
    o.body ? html`<div data-slot="empty-description">${o.body}</div>` : ""
  }${o.actions ? html`<div data-slot="empty-actions">${o.actions}</div>` : ""}</div>`;

/** A table in the theme's table look. `rows` is already rendered <tr>s. */
export const table = (head: Part[], rows: Raw[], emptyRow?: Part) =>
  html`<div class="pf-table"><table data-slot="table"><thead><tr>${head.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${rows}${
    rows.length === 0 && emptyRow ? html`<tr><td colspan="${head.length}" class="pf-muted">${emptyRow}</td></tr>` : ""
  }</tbody></table></div>`;

export const kbd = (k: string) => html`<kbd data-slot="kbd">${k}</kbd>`;

/** Page title row: heading, optional muted line under it, actions on the right. */
export const pageHeader = (title: Part, o: { description?: Part; actions?: Part; back?: { href: string; label: string } } = {}) =>
  html`<div class="pf-page-head">${o.back ? html`<a class="pf-back" href="${o.back.href}">${icon("arrowLeft", 14)}${o.back.label}</a>` : ""}<div class="pf-page-row"><div class="pf-page-title"><h1>${title}</h1>${
    o.description ? html`<p class="pf-muted">${o.description}</p>` : ""
  }</div>${o.actions ? html`<div class="pf-actions">${o.actions}</div>` : ""}</div></div>`;
