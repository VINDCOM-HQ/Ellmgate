export const WEBUI_USER_MESSAGE_COLLAPSED_HEIGHT_PX = 80

export function userMessageContentOverflows(scrollHeight: number, clientHeight: number, expanded: boolean): boolean {
  if (expanded) return false
  return scrollHeight > clientHeight + 2
}
