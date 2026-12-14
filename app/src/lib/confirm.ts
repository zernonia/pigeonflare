// One confirm dialog for the whole app (UI SDK AlertDialog), awaited like window.confirm.
import { createConfirm } from "@ui-sdk/vue/alert-dialog";

export interface ConfirmPayload {
  title: string;
  description?: string;
  action?: string;
  destructive?: boolean;
}
export const confirmer = createConfirm<ConfirmPayload>();
export const confirm = (p: ConfirmPayload) => confirmer(p);
