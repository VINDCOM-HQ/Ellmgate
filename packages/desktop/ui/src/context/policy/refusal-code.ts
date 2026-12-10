export function refusalCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("error" in error)) return undefined
  const body = error.error
  if (typeof body !== "object" || body === null || !("code" in body)) return undefined
  return typeof body.code === "string" ? body.code : undefined
}
