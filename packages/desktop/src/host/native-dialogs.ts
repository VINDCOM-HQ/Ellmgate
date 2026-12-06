import { open, save } from "@tauri-apps/plugin-dialog"
import { t } from "../l10n"

type PickOptions = { title?: string; multiple?: boolean }

function pickPaths(directory: boolean, fallbackTitle: () => string) {
  return (options?: PickOptions) =>
    open({ directory, multiple: options?.multiple ?? false, title: options?.title ?? fallbackTitle() })
}

export const nativeDialogs = {
  openDirectoryPickerDialog: pickPaths(true, () => t("desktop.dialog.chooseFolder")),
  openFilePickerDialog: pickPaths(false, () => t("desktop.dialog.chooseFile")),
  saveFilePickerDialog: (options?: { title?: string; defaultPath?: string }) =>
    save({ title: options?.title ?? t("desktop.dialog.chooseSaveLocation"), defaultPath: options?.defaultPath }),
}
