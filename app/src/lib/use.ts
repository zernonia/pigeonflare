// Small composables: load data with a loading flag (pages show uispace skeletons meanwhile),
// and run an action with toasts for the outcome.
import { ref, shallowRef } from "vue";
import { toast } from "@uispace/core/toaster";

export function useLoad<T>(load: () => Promise<T>) {
  const data = shallowRef<T | null>(null);
  const loading = ref(true);
  const error = ref<string | null>(null);
  async function reload(quiet = false) {
    if (!quiet) loading.value = true;
    error.value = null;
    try {
      data.value = await load();
    } catch (e) {
      error.value = (e as Error).message;
    } finally {
      loading.value = false;
    }
  }
  reload();
  return { data, loading, error, reload };
}

export function useAction() {
  const busy = ref(false);
  async function run<T>(fn: () => Promise<T>, success?: string | ((r: T) => string)): Promise<T | undefined> {
    busy.value = true;
    try {
      const r = await fn();
      const msg = typeof success === "function" ? success(r) : success;
      if (msg) toast({ title: msg });
      return r;
    } catch (e) {
      toast({ title: "That didn't work", description: (e as Error).message, duration: 7000 });
      return undefined;
    } finally {
      busy.value = false;
    }
  }
  return { busy, run };
}

export const fmtDate = (t: number | string | null | undefined) =>
  t ? new Date(t).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC" : "—";
