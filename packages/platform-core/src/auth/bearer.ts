export type BearerTokens = { readonly accessToken: string }

export function bearerFor(tokens: BearerTokens): string {
  return tokens.accessToken
}
