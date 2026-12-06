import { type as osType } from "@tauri-apps/plugin-os"

function reportedOs(): string | null {
  try {
    return osType()
  } catch {
    return null
  }
}

const running = reportedOs()

export const drawsOwnWindowChrome = running === "windows"
