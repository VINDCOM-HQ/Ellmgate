import { z } from "zod"
import type { KeyProvider } from "../key-provider"
import { fetchKeyProvider, KEY_PROVIDER_TIMEOUT_MS, keyProviderHeaders, readKeyProviderReply } from "./provider-http"

const TransitReply = z.object({
  data: z.object({ ciphertext: z.string().min(1).optional(), plaintext: z.string().min(1).optional() }).optional(),
})

type TransitReply = z.infer<typeof TransitReply>

export class VaultKeyProvider implements KeyProvider {
  readonly id = "vault"

  constructor(
    private readonly addr: string,
    private readonly token: string,
    private readonly transitKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(path: string, body: Record<string, unknown>): Promise<TransitReply> {
    const res = await fetchKeyProvider(this.fetchImpl, `${this.addr.replace(/\/$/, "")}${path}`, {
      method: "POST",
      headers: keyProviderHeaders({ "content-type": "application/json", "x-vault-token": this.token }),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(KEY_PROVIDER_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`Vault ${path} failed: ${res.status}`)
    return readKeyProviderReply(res, TransitReply, "Vault")
  }

  async wrapDek(dekHex: string, _tenantId: string): Promise<string> {
    const out = await this.call(`/v1/transit/encrypt/${this.transitKey}`, { plaintext: btoa(dekHex) })
    const ct = out.data?.ciphertext
    if (!ct) throw new Error("Vault returned no ciphertext")
    return ct
  }

  async unwrapDek(wrappedDek: string, _tenantId: string): Promise<string> {
    const out = await this.call(`/v1/transit/decrypt/${this.transitKey}`, { ciphertext: wrappedDek })
    const pt = out.data?.plaintext
    if (!pt) throw new Error("Vault returned no plaintext")
    return atob(pt)
  }
}
