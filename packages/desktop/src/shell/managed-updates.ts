import { message } from "@tauri-apps/plugin-dialog"
import { loadSavedLocale, t } from "../l10n"

export const SELF_UPDATE_ENABLED = false

export async function showManagedUpdatesNotice() {
  await loadSavedLocale()
  await message(t("desktop.notice.updatesManagedDetail"), { title: t("desktop.notice.updatesManaged") })
}
