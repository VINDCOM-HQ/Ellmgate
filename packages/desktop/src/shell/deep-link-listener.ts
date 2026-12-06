import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link"
import { splitEnrollmentLinks } from "../enrollment/deep-link"
import { runEnrollmentLink } from "../enrollment/service"
import { DEEP_LINK_EVENT, enqueueDeepLinks } from "./deep-link-queue"

function routeIncoming(urls: string[]): void {
  const { enrollment, other } = splitEnrollmentLinks(urls)
  if (enrollment[0]) void runEnrollmentLink(enrollment[0])
  if (other.length === 0) return
  const forwarded = [...other]
  enqueueDeepLinks(window, forwarded)
  window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: { urls: forwarded } }))
}

export async function watchDeepLinks(): Promise<void> {
  const launchedWith = await getCurrent().catch(() => null)
  if (launchedWith && launchedWith.length > 0) routeIncoming(launchedWith)
  await onOpenUrl(routeIncoming).catch(() => undefined)
}
