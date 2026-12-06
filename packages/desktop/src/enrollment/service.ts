import { createSignal } from "solid-js"
import { Store } from "@tauri-apps/plugin-store"
import type { EnrollmentFlow } from "@vindcom/platform-core/enrollment/enrollment-flow"
import { commands } from "../bindings"
import { endCurrentSession } from "../enterprise-session"
import { createLinkClaims, type ClaimStore } from "./deep-link"
import { createDesktopEnrollment, type EnrolHooks, type Prompt } from "./desktop-enrollment"
import { outcomeNotice, type Notice } from "./messages"

const STORE_FILE = "ellmgate.enrollment.dat"

const [prompt, setPrompt] = createSignal<Prompt | null>(null)
const [notice, setNotice] = createSignal<Notice | null>(null)

const loadStore = (() => {
  const cache: { store?: Promise<Store> } = {}
  return () => (cache.store ??= Store.load(STORE_FILE))
})()

const claimStore: ClaimStore = {
  get: async (key) => (await loadStore()).get(key),
  set: async (key, value) => (await loadStore()).set(key, value),
  save: async () => (await loadStore()).save(),
}

const linkClaims = createLinkClaims(claimStore)

export async function relaunchDesktop(): Promise<void> {
  await commands.relaunchClean()
}

export const desktopEnrollment = createDesktopEnrollment({
  invoke: (request) => commands.engineEnrollment(request),
  relaunch: relaunchDesktop,
  endSession: endCurrentSession,
  onPrompt: setPrompt,
})

export const enrollmentPrompt = prompt
export const enrollmentNotice = notice

export function dismissEnrollmentNotice(): void {
  setNotice(null)
}

export function showEnrollmentNotice(next: Notice): void {
  setNotice(next)
}

export async function runEnrollment(input: EnrollmentFlow.Input, hooks?: EnrolHooks): Promise<EnrollmentFlow.Outcome> {
  setNotice(null)
  const outcome = await desktopEnrollment.enrol(input, hooks)
  setNotice(outcomeNotice(outcome))
  return outcome
}

export async function runEnrollmentLink(link: string): Promise<void> {
  if (await linkClaims.isClaimed(link).catch(() => false)) return
  await runEnrollment(
    { kind: "link", link },
    {
      beforeRestart: async () => {
        await linkClaims.claim(link).catch(() => false)
      },
    },
  )
}
