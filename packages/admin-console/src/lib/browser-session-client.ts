import { z } from "zod"
import { ConsoleApiError, consoleData } from "#lib/console-fetch.ts"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"

export namespace BrowserSessionClient {
  const SignedIn = z.object({ passwordChangeRequired: z.boolean() })
  export type SignedIn = z.infer<typeof SignedIn>

  const RecoverySheet = z.object({
    type: z.string(),
    v: z.number(),
    deploymentId: z.string(),
    kid: z.string(),
    publicKey: z.string(),
    privateKey: z.string(),
    createdAt: z.string(),
    checksum: z.string(),
  })

  const SetupCompleted = z.object({ recovery: RecoverySheet.nullable(), recoveryPending: z.boolean() })
  export type SetupCompleted = z.infer<typeof SetupCompleted>

  const PasswordChanged = z.object({ reauthenticationRequired: z.boolean() })

  export const SIGN_IN_FAILED = "Sign-in failed. Please try again."
  export const SETUP_FAILED = "Setup failed. Please try again."
  export const PASSWORD_CHANGE_FAILED = "Your password could not be changed. Check your connection and try again."

  export function failureMessage(failure: unknown, fallback: string): string {
    return failure instanceof ConsoleApiError ? failure.message : fallback
  }

  function jsonRequest(method: "POST" | "PUT", body: unknown): RequestInit {
    return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  }

  export function signInWithPassword(input: { email: string; password: string }): Promise<SignedIn> {
    return consoleData(
      BrowserSessionPaths.COLLECTION,
      SignedIn,
      "Invalid credentials",
      jsonRequest("POST", { grant: "password", ...input }),
    )
  }

  export function signInWithCode(input: { code: string; codeVerifier?: string; nonce: string }): Promise<SignedIn> {
    return consoleData(
      BrowserSessionPaths.COLLECTION,
      SignedIn,
      "Token exchange failed",
      jsonRequest("POST", { grant: "authorization_code", ...input }),
    )
  }

  export function completeSetup(input: {
    email: string
    password: string
    setupCode: string
  }): Promise<SetupCompleted> {
    return consoleData(BrowserSessionPaths.SETUP, SetupCompleted, "Setup failed.", jsonRequest("POST", input))
  }

  export async function changePassword(newPassword: string): Promise<void> {
    await consoleData(
      BrowserSessionPaths.PASSWORD,
      PasswordChanged,
      "Your password could not be changed. Try again.",
      jsonRequest("PUT", { newPassword }),
    )
  }
}
