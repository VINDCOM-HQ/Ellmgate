import { NOT_CONFIGURED_MESSAGE } from "../enterprise/not-configured"
import type { ConnectionReasonCode, PanelFailureCode, SignInFailureCode, SignInNotice } from "../panel/protocol"

export function panelFailureText(code: PanelFailureCode): string {
  switch (code) {
    case "not_configured":
      return NOT_CONFIGURED_MESSAGE
    case "license_inactive":
      return "Your Ellmgate licence is inactive."
    case "session_expired":
      return "Your Ellmgate session expired. Sign in again to continue."
    case "session_load_failed":
      return "The session could not be loaded."
    case "agent_start_failed":
      return "The agent could not be started."
    case "compaction_unavailable":
      return "Open a conversation with a previous model reply, then send /compact on its own."
    case "request_failed":
      return "The request failed. Try again."
    case "policy_hold_acknowledge_failed":
      return "The chat could not be resumed. Check your connection and try again."
    case "improvement_unavailable":
      return "Improvement is not offered for this agent here. Send the prompt instead."
    case "lessons_failed":
      return "The lessons could not be updated. Try again."
  }
}

export function signInFailureText(code: SignInFailureCode): string {
  switch (code) {
    case "sign_in_incomplete":
      return "Sign-in did not complete. Try again."
  }
}

export function connectionReasonText(code: ConnectionReasonCode): string {
  switch (code) {
    case "agent_start_failed":
      return "the agent could not be started"
    case "agent_restart_failed":
      return "the agent stopped and could not be restarted"
    case "event_stream_interrupted":
      return "the connection to the agent was interrupted"
    case "session_expired":
      return "your session expired"
  }
}

export function signInNoticeText(notice: SignInNotice): string {
  switch (notice.code) {
    case "invalid_credentials":
      return "Invalid credentials."
    case "session_expired":
      return "The sign-in took too long. Sign in again."
    case "temporary_password_expired":
      return "Your temporary password has expired. Ask an administrator for a new one."
    case "rate_limited":
      return `Too many attempts. Try again in ${notice.retryAfterSeconds} seconds.`
    case "not_available":
      return "Signing in with a password is not available on this server."
    case "refused":
      return "The sign-in server refused this app."
    case "insecure":
      return "The sign-in server must use HTTPS."
    case "invalid_reply":
      return "The sign-in server's reply is not valid."
    case "unavailable":
      return "The sign-in server could not be reached."
    case "password_change_required":
      return "Choose a new password to finish signing in."
    case "invalid_new_password":
      return notice.rule
  }
}
