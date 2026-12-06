import { getCurrentWindow } from "@tauri-apps/api/window"
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification"

async function notificationsAllowed(): Promise<boolean> {
  if (await isPermissionGranted().catch(() => false)) return true
  return (await requestPermission().catch(() => "denied")) === "granted"
}

async function windowHasFocus(): Promise<boolean> {
  return getCurrentWindow()
    .isFocused()
    .catch(() => document.hasFocus())
}

export async function notifyWhenUnfocused(title: string, description?: string): Promise<void> {
  if (!(await notificationsAllowed())) return
  if (await windowHasFocus()) return
  try {
    sendNotification({ title, body: description ?? "" })
  } catch {
    return
  }
}
