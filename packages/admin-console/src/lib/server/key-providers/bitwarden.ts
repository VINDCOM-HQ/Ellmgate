import { z } from "zod"
import type { KeyProvider } from "../key-provider"
import { fetchKeyProvider, KEY_PROVIDER_TIMEOUT_MS, keyProviderHeaders, readKeyProviderReply } from "./provider-http"

const CreatedSecret = z.object({ id: z.string().min(1).optional() })
const StoredSecret = z.object({ value: z.string().min(1).optional() })

export class BitwardenKeyProvider implements KeyProvider {
  readonly id = "bitwarden"

  constructor(
    private readonly apiUrl: string,
    private readonly accessToken: string,
    private readonly projectId: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private base(): string {
    return this.apiUrl.replace(/\/$/, "")
  }

  private headers(): Record<string, string> {
    return keyProviderHeaders({ "content-type": "application/json", authorization: `Bearer ${this.accessToken}` })
  }

  async wrapDek(dekHex: string, tenantId: string): Promise<string> {
    const res = await fetchKeyProvider(this.fetchImpl, `${this.base()}/secrets`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        key: `ellmgate-dek-${tenantId}`,
        value: dekHex,
        note: "Ellmgate per-tenant data key",
        projectIds: [this.projectId],
      }),
      signal: AbortSignal.timeout(KEY_PROVIDER_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`Bitwarden create secret failed: ${res.status}`)
    const created = await readKeyProviderReply(res, CreatedSecret, "Bitwarden")
    if (!created.id) throw new Error("Bitwarden returned no secret id")
    return created.id
  }

  async unwrapDek(wrappedDek: string, _tenantId: string): Promise<string> {
    const res = await fetchKeyProvider(this.fetchImpl, `${this.base()}/secrets/${wrappedDek}`, {
      method: "GET",
      headers: this.headers(),
      signal: AbortSignal.timeout(KEY_PROVIDER_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`Bitwarden read secret failed: ${res.status}`)
    const secret = await readKeyProviderReply(res, StoredSecret, "Bitwarden")
    if (!secret.value) throw new Error("Bitwarden secret has no value")
    return secret.value
  }
}
