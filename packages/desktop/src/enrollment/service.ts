import { createSignal } from "solid-js"
import { commands } from "../bindings"
import { createDesktopEnrollment } from "./desktop-enrollment"
import { ADMINISTRATOR_REQUIRED_NOTICE, type Notice } from "./messages"

const [notice, setNotice] = createSignal<Notice | null>(null)

export async function relaunchDesktop(): Promise<void> {
  await commands.relaunchClean()
}

export const desktopEnrollment = createDesktopEnrollment({
  invoke: (request) => commands.engineEnrollment(request),
})

export const enrollmentNotice = notice

export function dismissEnrollmentNotice(): void {
  setNotice(null)
}

export function refuseEnrollmentLink(): void {
  setNotice(ADMINISTRATOR_REQUIRED_NOTICE)
}
