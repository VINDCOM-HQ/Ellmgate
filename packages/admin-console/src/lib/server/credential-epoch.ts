import { CredentialVersion } from "@vindcom/platform-core/auth/credential-version"
import type { CredentialBump, CredentialState } from "#lib/server/credential-state-store.ts"

export type CredentialVerdict = "current" | "stale" | "disabled" | "unknown-user"

export namespace CredentialCheck {
  export function issuedBeforeEpoch(
    tokensValidAfter: Date | null | undefined,
    issuedAtSeconds: number | undefined,
  ): boolean {
    const epoch = tokensValidAfter ? CredentialVersion.epochSeconds(tokensValidAfter) : null
    return CredentialVersion.idpTokenStale(issuedAtSeconds, epoch)
  }

  export function consoleCredential(
    state: CredentialState | null,
    version: unknown,
    mode: "local" | "oidc",
    issuedAtSeconds?: number,
  ): CredentialVerdict {
    if (!state) return mode === "local" ? "unknown-user" : "current"
    if (!state.enabled) return "disabled"
    if (CredentialVersion.consoleTokenStale(version, state.credentialVersion)) return "stale"
    if (version === undefined && issuedBeforeEpoch(state.tokensValidAfter, issuedAtSeconds)) return "stale"
    return "current"
  }

  export function idpCredential(state: CredentialState | null, issuedAtSeconds: number | undefined): CredentialVerdict {
    if (!state) return "current"
    if (!state.enabled) return "disabled"
    return issuedBeforeEpoch(state.tokensValidAfter, issuedAtSeconds) ? "stale" : "current"
  }
}

export namespace CredentialEpoch {
  export interface RevocationCounts {
    readonly sessionsRevoked: number | null
    readonly refreshTokensRevoked: number | null
  }

  export function revocationAuditDetails(counts: RevocationCounts, bump: CredentialBump) {
    return {
      sessionsRevoked: counts.sessionsRevoked ?? 0,
      ...(counts.sessionsRevoked === null ? { sessionRevocationFailed: true } : {}),
      refreshTokensRevoked: counts.refreshTokensRevoked ?? 0,
      ...(counts.refreshTokensRevoked === null ? { refreshTokenRevocationFailed: true } : {}),
      credentialVersion: bump.credentialVersion,
      tokensValidAfter: bump.tokensValidAfter instanceof Date ? bump.tokensValidAfter.toISOString() : null,
    }
  }
}
