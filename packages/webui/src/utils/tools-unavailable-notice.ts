export const TOOLS_UNAVAILABLE_HEADER = "x-ellmgate-tools-unavailable"

export const TOOLS_UNAVAILABLE_TEXT =
  "Tools are unavailable for this reply because your organisation's tool settings could not be loaded. Try again shortly."

export function toolsUnavailableFrom(headers: Headers): boolean {
  return headers.get(TOOLS_UNAVAILABLE_HEADER)?.trim() === "1"
}
