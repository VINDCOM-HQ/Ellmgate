export const CONSOLE_ASSISTANT_CHANGED_EVENT = "ellmgate:console-assistant-changed"

export function notifyConsoleAssistantChanged(): void {
  if (typeof window === "undefined") return
  window.dispatchEvent(new CustomEvent(CONSOLE_ASSISTANT_CHANGED_EVENT))
}
