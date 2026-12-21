import { z } from "zod"
import type { KeyProvider } from "../key-provider"
import { signedHeaders } from "./sigv4"
import { fetchKeyProvider, KEY_PROVIDER_TIMEOUT_MS, keyProviderHeaders, readKeyProviderReply } from "./provider-http"

export interface AwsKmsConfig {
  keyId: string
  region: string
  accessKeyId: string
  secretAccessKey: string
}

const KmsReply = z.object({
  CiphertextBlob: z.string().optional(),
  Plaintext: z.string().optional(),
})

type KmsReply = z.infer<typeof KmsReply>

export class AwsKmsKeyProvider implements KeyProvider {
  readonly id = "aws-kms"

  constructor(
    private readonly cfg: AwsKmsConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private async call(target: string, body: Record<string, unknown>): Promise<KmsReply> {
    const host = `kms.${this.cfg.region}.amazonaws.com`
    const payload = JSON.stringify(body)
    const headers = await signedHeaders({
      region: this.cfg.region,
      service: "kms",
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      host,
      target,
      body: payload,
      now: this.clock(),
    })
    const res = await fetchKeyProvider(this.fetchImpl, `https://${host}/`, {
      method: "POST",
      headers: keyProviderHeaders(headers),
      body: payload,
      signal: AbortSignal.timeout(KEY_PROVIDER_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`AWS KMS ${target} failed: ${res.status}`)
    return readKeyProviderReply(res, KmsReply, "AWS KMS")
  }

  async wrapDek(dekHex: string, _tenantId: string): Promise<string> {
    const out = await this.call("TrentService.Encrypt", { KeyId: this.cfg.keyId, Plaintext: btoa(dekHex) })
    const blob = out.CiphertextBlob
    if (typeof blob !== "string") throw new Error("AWS KMS returned no CiphertextBlob")
    return blob
  }

  async unwrapDek(wrappedDek: string, _tenantId: string): Promise<string> {
    const out = await this.call("TrentService.Decrypt", { CiphertextBlob: wrappedDek, KeyId: this.cfg.keyId })
    const plaintext = out.Plaintext
    if (typeof plaintext !== "string") throw new Error("AWS KMS returned no Plaintext")
    return atob(plaintext)
  }
}
