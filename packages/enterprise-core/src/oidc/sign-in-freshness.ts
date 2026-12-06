export namespace SignInFreshness {
  export const DEFAULT_MAX_AGE_SECONDS = 30 * 24 * 60 * 60
  export const AUTH_TIME_CLAIMS_REQUEST = JSON.stringify({ id_token: { auth_time: { essential: true } } })

  export type ProviderCapabilities = {
    readonly claims_parameter_supported?: boolean
    readonly prompt_values_supported?: readonly string[]
  }

  function freshPrompt(provider: ProviderCapabilities): string {
    const prompts = provider.prompt_values_supported
    return !prompts || prompts.includes("login") ? "login" : "select_account"
  }

  export function params(fresh: boolean, provider: ProviderCapabilities): Readonly<Record<string, string>> {
    const age: Record<string, string> = fresh
      ? { prompt: freshPrompt(provider), max_age: "0" }
      : { max_age: String(DEFAULT_MAX_AGE_SECONDS) }
    return provider.claims_parameter_supported === true ? { ...age, claims: AUTH_TIME_CLAIMS_REQUEST } : age
  }
}
