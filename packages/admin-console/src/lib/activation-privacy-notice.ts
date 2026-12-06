export const ACTIVATION_PRIVACY_POLICY_URL = "https://ellmgate.ai/privacy"

export type ActivationNoticeKind = "activate" | "request"

export type ActivationPrivacyNotice = {
  readonly sent: string
  readonly purpose: string
}

const BASE_DETAILS =
  "your sign-in email address, this organisation name, the console's web address and version, and the IP address you are connecting from"

const PURPOSE = "VINDCOM uses them to issue, check and support your licence, and keeps them while the licence is active and for 7 years after."

export function activationPrivacyNotice(kind: ActivationNoticeKind): ActivationPrivacyNotice {
  const sent =
    kind === "request"
      ? `Registering interest sends VINDCOM ${BASE_DETAILS}, plus any details you add, encrypted before they leave this console.`
      : `Activating sends VINDCOM ${BASE_DETAILS}.`
  return { sent, purpose: PURPOSE }
}
