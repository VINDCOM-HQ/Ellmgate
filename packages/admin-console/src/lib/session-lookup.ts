export const SESSION_KEY_MAX_LENGTH = 200

export type SessionLookupRequest =
  | { ok: true; value: string | null; raw: string }
  | { ok: false; reason: string; raw: string }

export function normaliseSessionLookupKey(raw: string | null | undefined): SessionLookupRequest {
  const text = (raw ?? "").trim()
  if (text === "") {
    return { ok: true, value: null, raw: "" }
  }
  if (text.length > SESSION_KEY_MAX_LENGTH) {
    return { ok: false, reason: "Session key is too long.", raw: text.slice(0, SESSION_KEY_MAX_LENGTH) }
  }
  if (!/^[A-Za-z0-9._:-]+$/.test(text)) {
    return {
      ok: false,
      reason: "Session keys contain letters, digits and the characters . _ : - only.",
      raw: text,
    }
  }
  return { ok: true, value: text, raw: text }
}
