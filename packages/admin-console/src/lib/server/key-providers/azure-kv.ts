import { z } from "zod"
import type { KeyProvider } from "../key-provider"
import { fetchKeyProvider, KEY_PROVIDER_TIMEOUT_MS, keyProviderHeaders, readKeyProviderReply } from "./provider-http"

const KeyOperationReply = z.object({ value: z.string().min(1).optional() })
const API_VERSION = "7.4"

function toB64Url(s: string): string {
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromB64Url(s: string): string {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/")
  return atob(padded)
}

export class AzureKeyVaultProvider implements KeyProvider {
  readonly id = "azure-kv"

  constructor(
    private readonly keyUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(op: "wrapkey" | "unwrapkey", value: string): Promise<string> {
    const url = `${this.keyUrl.replace(/\/$/, "")}/${op}?api-version=${API_VERSION}`
    const res = await fetchKeyProvider(this.fetchImpl, url, {
      method: "POST",
      headers: keyProviderHeaders({ "content-type": "application/json", authorization: `Bearer ${this.token}` }),
      body: JSON.stringify({ alg: "RSA-OAEP-256", value }),
      signal: AbortSignal.timeout(KEY_PROVIDER_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`Azure Key Vault ${op} failed: ${res.status}`)
    const out = await readKeyProviderReply(res, KeyOperationReply, "Azure Key Vault")
    if (!out.value) throw new Error(`Azure Key Vault ${op} returned no value`)
    return out.value
  }

  async wrapDek(dekHex: string, _tenantId: string): Promise<string> {
    return this.call("wrapkey", toB64Url(dekHex))
  }

  async unwrapDek(wrappedDek: string, _tenantId: string): Promise<string> {
    return fromB64Url(await this.call("unwrapkey", wrappedDek))
  }
}
