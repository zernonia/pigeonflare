import { reactive } from "vue";
import { api } from "./api";

export interface Publication {
  id: string;
  name: string;
  slug: string;
  description: string;
  fromName: string;
  fromEmail: string;
  replyTo: string | null;
  websiteUrl: string | null;
  footerAddress: string;
  allowedOrigins: string[];
  webhookUrl: string | null;
  sender: "cloudflare" | "ses";
  doubleOptIn: boolean;
  archiveEnabled: boolean;
}

export const session = reactive({
  ready: false,
  email: "",
  publications: [] as { id: string; name: string; slug: string }[],
  publication: null as Publication | null,
  baseUrl: "",
  access: null as { hostname: string } | null,
});

export async function loadSession() {
  const s = await api("/session");
  if (!s.signedIn) return false;
  Object.assign(session, s, { ready: true });
  return true;
}
