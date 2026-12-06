import { z } from "zod"

export const DEVICE_KEY_UNAVAILABLE_CODE = "device_key_unavailable"

const SIGNATURE_REJECTED_MESSAGE =
  "This Mac's keychain helper isn't signed by your organisation's release identity, so your organisation's configuration can't be verified. Release builds refuse an unsigned helper until release signing is configured; contact your administrator."
const HELPER_MISSING_MESSAGE =
  "This device's keychain helper is missing from the Ellmgate installation, so your organisation's configuration can't be verified. Install the Ellmgate package from your administrator."
const HELPER_UNTRUSTED_MESSAGE =
  "This device's keychain helper failed its file safety checks (ownership or permissions), so your organisation's configuration can't be verified. Reinstall Ellmgate or ask your administrator."

export const DEVICE_KEY_FALLBACK =
  "This device's key is unavailable, so your organisation's configuration can't be verified. Ask your administrator for help."

const Reason = z.enum(["helper_signature_rejected", "helper_not_found", "helper_untrusted"]).optional().catch(undefined)

const Coded = z.object({
  code: z.literal(DEVICE_KEY_UNAVAILABLE_CODE),
  details: z.object({ reason: Reason }).optional().catch(undefined),
})

const Envelope = z.object({ error: Coded })

function messageFor(reason: z.infer<typeof Reason>): string {
  switch (reason) {
    case "helper_signature_rejected":
      return SIGNATURE_REJECTED_MESSAGE
    case "helper_not_found":
      return HELPER_MISSING_MESSAGE
    case "helper_untrusted":
      return HELPER_UNTRUSTED_MESSAGE
    default:
      return DEVICE_KEY_FALLBACK
  }
}

export function deviceKeyRefusalMessage(error: unknown): string | null {
  const envelope = Envelope.safeParse(error)
  if (envelope.success) return messageFor(envelope.data.error.details?.reason)
  const coded = Coded.safeParse(error)
  if (coded.success) return messageFor(coded.data.details?.reason)
  return null
}
