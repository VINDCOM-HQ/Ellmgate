import { z } from "zod"
import type { KeyProvider } from "../key-provider"
import { fetchKeyProvider, KEY_PROVIDER_TIMEOUT_MS, keyProviderHeaders, readKeyProviderReply } from "./provider-http"

const OpField = z.object({
  id: z.string().optional(),
  label: z.string().optional(),
  type: z.string().optional(),
  value: z.string().optional(),
})

const OpItem = z.object({
  id: z.string().optional(),
  fields: z.array(OpField).optional(),
})

async function opItem(res: Response): Promise<z.infer<typeof OpItem>> {
  return readKeyProviderReply(res, OpItem, "1Password")
}

export class OnePasswordKeyProvider implements KeyProvider {
  readonly id = "onepassword"

  constructor(
    private readonly connectUrl: string,
    private readonly token: string,
    private readonly vaultId: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private base(): string {
    return this.connectUrl.replace(/\/$/, "")
  }

  private headers(): Record<string, string> {
    return keyProviderHeaders({ "content-type": "application/json", authorization: `Bearer ${this.token}` })
  }

  async wrapDek(dekHex: string, tenantId: string): Promise<string> {
    const item = {
      vault: { id: this.vaultId },
      title: `ellmgate-dek-${tenantId}`,
      category: "API_CREDENTIAL",
      fields: [{ id: "credential", label: "dek", type: "CONCEALED", value: dekHex }],
    }
    const res = await fetchKeyProvider(this.fetchImpl, `${this.base()}/v1/vaults/${this.vaultId}/items`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(item),
      signal: AbortSignal.timeout(KEY_PROVIDER_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`1Password create item failed: ${res.status}`)
    const created = await opItem(res)
    if (!created.id) throw new Error("1Password returned no item id")
    return created.id
  }

  async unwrapDek(wrappedDek: string, _tenantId: string): Promise<string> {
    const res = await fetchKeyProvider(this.fetchImpl, `${this.base()}/v1/vaults/${this.vaultId}/items/${wrappedDek}`, {
      method: "GET",
      headers: this.headers(),
      signal: AbortSignal.timeout(KEY_PROVIDER_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`1Password read item failed: ${res.status}`)
    const item = await opItem(res)
    const field = item.fields?.find((f) => f.label === "dek" || f.id === "credential")
    if (!field?.value) throw new Error("1Password item has no dek field")
    return field.value
  }
}
