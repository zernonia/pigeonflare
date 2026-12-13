// Minimal typed client for the Cloudflare REST API. No SDK: only the calls Pigeonflare needs.

export const CF_API = "https://api.cloudflare.com/client/v4";
export const CF_OAUTH = {
  authorize: "https://dash.cloudflare.com/oauth2/auth",
  token: "https://dash.cloudflare.com/oauth2/token",
  revoke: "https://dash.cloudflare.com/oauth2/revoke",
};

export class CfApiError extends Error {
  constructor(
    public status: number,
    public codes: number[],
    message: string,
  ) {
    super(message);
  }
}

interface Envelope<T> {
  success: boolean;
  result: T;
  errors?: { code: number; message: string }[];
  result_info?: { page?: number; total_pages?: number; next_cursor?: string | null };
}

export interface CfAccount {
  id: string;
  name: string;
}
export interface CfZone {
  id: string;
  name: string;
  status: string;
}
export interface CfSendingDomain {
  name: string;
  tag: string;
  enabled: boolean;
  return_path_domain?: string;
}
export interface CfQueue {
  queue_id: string;
  queue_name: string;
}
export interface CfSubscription {
  id: string;
  name: string;
  enabled: boolean;
  events: string[];
  source: { type: string; zone_id?: string; domain?: string };
  destination: { type: string; queue_id: string };
}
export interface CfSuppression {
  id: string;
  email: string;
  reason: "manual" | "complaint" | "hard_bounce" | "soft_bounce" | "policy";
  read_only: boolean;
  note?: string | null;
  expires_at?: string | null;
  scope: { type: "account" } | { type: "sending_domain"; value: string };
}

export class CfClient {
  constructor(
    private token: string,
    private fetcher: typeof fetch = fetch,
    private base: string = CF_API,
  ) {}

  async call<T>(method: string, path: string, body?: unknown): Promise<Envelope<T>> {
    // Call fetch unbound: in workerd, `obj.fetch(...)` throws "Illegal invocation".
    const doFetch = this.fetcher;
    const res = await doFetch(`${this.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json: Envelope<T> | null = null;
    try {
      json = (await res.json()) as Envelope<T>;
    } catch {
      /* non-JSON error page */
    }
    if (!res.ok || !json?.success) {
      const errs = json?.errors ?? [];
      throw new CfApiError(res.status, errs.map((e) => e.code), errs.map((e) => e.message).join("; ") || `Cloudflare API ${res.status}`);
    }
    return json;
  }

  private async pages<T>(path: string, perPage = 50, max = 20): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= max; page++) {
      const sep = path.includes("?") ? "&" : "?";
      const r = await this.call<T[]>("GET", `${path}${sep}page=${page}&per_page=${perPage}`);
      out.push(...r.result);
      const total = r.result_info?.total_pages ?? 1;
      if (page >= total || r.result.length === 0) break;
    }
    return out;
  }

  listAccounts() {
    return this.pages<CfAccount>("/accounts");
  }
  listZones(accountId: string) {
    return this.pages<CfZone>(`/zones?account.id=${encodeURIComponent(accountId)}`);
  }
  async listSendingDomains(zoneId: string) {
    return (await this.call<CfSendingDomain[]>("GET", `/zones/${zoneId}/email/sending/subdomains`)).result;
  }
  listQueues(accountId: string) {
    return this.pages<CfQueue>(`/accounts/${accountId}/queues`, 100);
  }
  async listSubscriptions(accountId: string) {
    return (await this.call<CfSubscription[]>("GET", `/accounts/${accountId}/event_subscriptions/subscriptions?per_page=100`)).result;
  }
  async createSubscription(accountId: string, body: Omit<CfSubscription, "id">) {
    return (await this.call<CfSubscription>("POST", `/accounts/${accountId}/event_subscriptions/subscriptions`, body)).result;
  }

  async listSuppressions(accountId: string, q: Record<string, string>): Promise<CfSuppression[]> {
    const out: CfSuppression[] = [];
    let cursor: string | null | undefined;
    for (let i = 0; i < 50; i++) {
      const params = new URLSearchParams({ per_page: "1000", ...q, ...(cursor ? { cursor } : {}) });
      const r = await this.call<CfSuppression[]>("GET", `/accounts/${accountId}/email/sending/suppressions?${params}`);
      out.push(...r.result);
      cursor = r.result_info?.next_cursor;
      if (!cursor) break;
    }
    return out;
  }
  async createSuppression(accountId: string, body: { email: string; note?: string; scope?: CfSuppression["scope"] }) {
    return (await this.call<CfSuppression>("POST", `/accounts/${accountId}/email/sending/suppressions`, body)).result;
  }
  async deleteSuppression(accountId: string, id: string) {
    await this.call<unknown>("DELETE", `/accounts/${accountId}/email/sending/suppressions/${id}`);
  }

  async accessOrganization(accountId: string) {
    return (await this.call<{ auth_domain: string; name: string }>("GET", `/accounts/${accountId}/access/organizations`)).result;
  }
  async createAccessPolicy(accountId: string, name: string, emails: string[]) {
    return (
      await this.call<{ id: string }>("POST", `/accounts/${accountId}/access/policies`, {
        name,
        decision: "allow",
        include: emails.map((email) => ({ email: { email } })),
      })
    ).result;
  }
  async createAccessApp(accountId: string, body: Record<string, unknown>) {
    return (await this.call<{ id: string; aud: string; domain: string }>("POST", `/accounts/${accountId}/access/apps`, body)).result;
  }
}
