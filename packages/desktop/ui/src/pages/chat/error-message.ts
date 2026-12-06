const serverDetail = (err: object): string | undefined => {
  if (!("data" in err)) return undefined
  const payload: unknown = err.data
  if (!payload || typeof payload !== "object" || !("message" in payload)) return undefined
  const text = payload.message
  return typeof text === "string" && text ? text : undefined
}

export function formatRequestError(err: unknown, fallback: string): string {
  const detail = err && typeof err === "object" ? serverDetail(err) : undefined
  if (detail) return detail
  return err instanceof Error ? err.message : fallback
}
