const RATE_LIMITED_MESSAGE = "Your organisation's rate limit was reached. Wait a minute, then try again."

const TOOL_REFUSED_MESSAGE =
  "Your organisation's policy does not allow a tool this turn needed. Ask your administrator if you need it."

export const POLICY_REFUSAL_MESSAGES = {
  content_policy_blocked: "Your organisation's content policy blocked this prompt. Change the prompt and try again.",
  prompt_too_large_for_policy:
    "This message is too large to check against your organisation's content policy. Shorten it or send it in smaller parts.",
  dlp_blocked:
    "Your organisation's data protection policy blocked this message. Remove the sensitive text and try again.",
  dlp_reply_withheld:
    "Your organisation's data protection policy withheld this reply because it contained protected information. Try asking in a different way.",
  dlp_policy_unavailable:
    "Your organisation's data protection policy could not be checked, so nothing was sent. Try again shortly.",
  rate_limited: RATE_LIMITED_MESSAGE,
  rate_limit_exceeded: RATE_LIMITED_MESSAGE,
  provider_rate_limited: "The AI provider is limiting requests. Wait a minute, then try again.",
  budget_exceeded: "Your organisation's budget for this period has been used up. Ask your administrator to raise it.",
  model_not_available: "Your organisation does not allow this model for you. Choose another model.",
  policy_blocked: "Blocked by your organisation's policy.",
  policy_hold:
    "This chat is paused because your organisation's policy blocked actions in it repeatedly. Choose Retry or Continue without it to go on.",
  tool_denied: TOOL_REFUSED_MESSAGE,
  mcp_tool_denied: TOOL_REFUSED_MESSAGE,
  mcp_definition_drift: TOOL_REFUSED_MESSAGE,
  mcp_gate_required: TOOL_REFUSED_MESSAGE,
  tool_not_allowed: TOOL_REFUSED_MESSAGE,
  advisor_blocked:
    "Your organisation's Advisor blocked a risky tool call in this reply. Change the request and try again.",
  advisor_unavailable:
    "Your organisation's Advisor could not review a tool call in this reply, so it was not run. Try again shortly.",
  web_access_denied:
    "Your organisation's web access policy blocked an address this turn needed. Ask your administrator if you need it.",
  attachments_disabled: "Your organisation's attachment policy does not allow attachments. Remove them and try again.",
  attachment_type_not_allowed:
    "Your organisation's attachment policy does not allow this file type. Remove it or attach a different file.",
  attachment_limit_exceeded:
    "The attachments are larger, or more numerous, than your organisation's attachment policy allows. Remove some and try again.",
} as const

export type PolicyRefusalCode = keyof typeof POLICY_REFUSAL_MESSAGES

export const GATEWAY_FAILURE_MESSAGES = {
  ...POLICY_REFUSAL_MESSAGES,
  provider_timeout: "The AI provider did not respond in time. Please try again, or choose a different model.",
  provider_unavailable: "The AI provider is temporarily unavailable. Please try again shortly.",
  token_expired: "Your session has expired. Sign in again to continue.",
  token_untrusted:
    "The gateway could not verify your sign-in, so signing in again will not help. Ask your administrator to check the gateway's sign-in settings.",
  gateway_no_response: "The gateway did not respond in time. Check your connection and try again.",
  gateway_stalled: "The response stopped arriving from the gateway. Please try again.",
  gateway_unreachable: "Lost the connection to the gateway. Check your connection and try again.",
  gateway_truncated: "The reply from the gateway ended before it finished. Please try again.",
  gateway_protocol: "The gateway sent a reply this app cannot read. Reload the page and try again.",
  provider_credential_required:
    "This provider has no API key yet. Ask your administrator to set one up in the admin console.",
  mcp_tool_timeout:
    "An MCP tool did not answer within the time its server allows. Try again, or ask your administrator to check the server.",
  chat_download_disabled:
    "Your organisation does not allow downloading chats. Ask your administrator if you need a copy of this chat.",
} as const

export const TURN_FAILED_MESSAGE = "The turn failed. Please try again."

export type GatewayFailureCode = keyof typeof GATEWAY_FAILURE_MESSAGES

export class GatewayFailureError extends Error {
  constructor(public readonly code: GatewayFailureCode) {
    super(GATEWAY_FAILURE_MESSAGES[code])
    this.name = "GatewayFailureError"
  }
}

const RESPONSE_CODES: readonly GatewayFailureCode[] = [
  "provider_timeout",
  "provider_unavailable",
  "token_expired",
  "token_untrusted",
  "provider_credential_required",
  "mcp_tool_timeout",
  "chat_download_disabled",
]

export function isPolicyRefusalCode(code: string): code is PolicyRefusalCode {
  return Object.hasOwn(POLICY_REFUSAL_MESSAGES, code)
}

export function isResponseCode(code: string): code is GatewayFailureCode {
  return isPolicyRefusalCode(code) || RESPONSE_CODES.some((known) => known === code)
}

export function failureForResponseCode(code: string | null): GatewayFailureError | null {
  if (!code || !isResponseCode(code)) return null
  return new GatewayFailureError(code)
}
