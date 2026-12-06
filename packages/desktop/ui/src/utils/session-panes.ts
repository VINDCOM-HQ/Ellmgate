const EVENT_NAME = "ellmgate:session-pane:open"

export function openSessionInPane(sessionId: string): void {
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { sessionId } }))
}
