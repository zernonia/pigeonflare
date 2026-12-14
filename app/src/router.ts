import { createRouter, createWebHistory } from "vue-router";
import { loadSession, session } from "./lib/session";

export const router = createRouter({
  history: createWebHistory("/admin/"),
  routes: [
    { path: "/login", component: () => import("./pages/Login.vue"), meta: { public: true, title: "Sign in" } },
    { path: "/", component: () => import("./pages/Overview.vue"), meta: { nav: "home", title: "Overview" } },
    { path: "/subscribers", component: () => import("./pages/Subscribers.vue"), meta: { nav: "subs", title: "Subscribers" } },
    { path: "/subscribers/:id", component: () => import("./pages/Subscriber.vue"), meta: { nav: "subs", title: "Subscriber" } },
    { path: "/campaigns", component: () => import("./pages/Campaigns.vue"), meta: { nav: "campaigns", title: "Campaigns" } },
    { path: "/campaigns/new", component: () => import("./pages/CampaignNew.vue"), meta: { nav: "campaigns", title: "New campaign" } },
    { path: "/campaigns/:id", component: () => import("./pages/Campaign.vue"), meta: { nav: "campaigns", title: "Campaign" } },
    { path: "/keys", component: () => import("./pages/Keys.vue"), meta: { nav: "keys", title: "API keys" } },
    { path: "/cloudflare", component: () => import("./pages/Cloudflare.vue"), meta: { nav: "cloudflare", title: "Cloudflare" } },
    { path: "/settings", component: () => import("./pages/Settings.vue"), meta: { nav: "settings", title: "Settings" } },
    { path: "/:rest(.*)*", component: () => import("./pages/NotFound.vue"), meta: { title: "Not found" } },
  ],
});

router.beforeEach(async (to) => {
  if (to.meta.public) return true;
  if (!session.ready && !(await loadSession())) return { path: "/login", query: to.fullPath !== "/" && !to.fullPath.startsWith("/login") ? { next: to.fullPath } : {} };
  // No newsletter yet: everything starts in Settings.
  if (!session.publication && to.path !== "/settings") return "/settings";
  return true;
});
router.afterEach((to) => {
  document.title = `${(to.meta.title as string) ?? "Dashboard"} · Pigeonflare`;
});
