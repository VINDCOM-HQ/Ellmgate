import { Encryption } from "@vindcom/platform-core/security/encryption"
import { env } from "#runtime-env"
import { VaultKeyProvider } from "./key-providers/vault"
import { AwsKmsKeyProvider } from "./key-providers/aws-kms"
import { AzureKeyVaultProvider } from "./key-providers/azure-kv"
import { OnePasswordKeyProvider } from "./key-providers/onepassword"
import { BitwardenKeyProvider } from "./key-providers/bitwarden"

export interface KeyProvider {
  readonly id: string
  wrapDek(dekHex: string, tenantId: string): Promise<string>
  unwrapDek(wrappedDek: string, tenantId: string): Promise<string>
}

class BuiltinKeyProvider implements KeyProvider {
  readonly id = "builtin"

  async wrapDek(dekHex: string, _tenantId: string): Promise<string> {
    return Encryption.encrypt(dekHex, env().ENCRYPTION_KEY)
  }

  async unwrapDek(wrappedDek: string, _tenantId: string): Promise<string> {
    return Encryption.decrypt(wrappedDek, env().ENCRYPTION_KEY)
  }
}

let provider: KeyProvider | undefined

function require_(value: string | undefined, name: string, forProvider: string): string {
  if (!value) throw new Error(`KEY_PROVIDER=${forProvider} requires ${name}`)
  return value
}

export function getKeyProvider(): KeyProvider {
  if (provider) return provider
  const e = env()
  switch (e.KEY_PROVIDER) {
    case "vault":
      provider = new VaultKeyProvider(
        require_(e.VAULT_ADDR, "VAULT_ADDR", "vault"),
        require_(e.VAULT_TOKEN, "VAULT_TOKEN", "vault"),
        require_(e.VAULT_TRANSIT_KEY, "VAULT_TRANSIT_KEY", "vault"),
      )
      break
    case "aws-kms":
      provider = new AwsKmsKeyProvider({
        keyId: require_(e.AWS_KMS_KEY_ID, "AWS_KMS_KEY_ID", "aws-kms"),
        region: require_(e.AWS_KMS_REGION, "AWS_KMS_REGION", "aws-kms"),
        accessKeyId: require_(e.AWS_KMS_ACCESS_KEY_ID, "AWS_KMS_ACCESS_KEY_ID", "aws-kms"),
        secretAccessKey: require_(e.AWS_KMS_SECRET_ACCESS_KEY, "AWS_KMS_SECRET_ACCESS_KEY", "aws-kms"),
      })
      break
    case "azure-kv":
      provider = new AzureKeyVaultProvider(
        require_(e.AZURE_KEYVAULT_KEY_URL, "AZURE_KEYVAULT_KEY_URL", "azure-kv"),
        require_(e.AZURE_KEYVAULT_TOKEN, "AZURE_KEYVAULT_TOKEN", "azure-kv"),
      )
      break
    case "onepassword":
      provider = new OnePasswordKeyProvider(
        require_(e.OP_CONNECT_URL, "OP_CONNECT_URL", "onepassword"),
        require_(e.OP_CONNECT_TOKEN, "OP_CONNECT_TOKEN", "onepassword"),
        require_(e.OP_VAULT_ID, "OP_VAULT_ID", "onepassword"),
      )
      break
    case "bitwarden":
      provider = new BitwardenKeyProvider(
        require_(e.BWS_API_URL, "BWS_API_URL", "bitwarden"),
        require_(e.BWS_ACCESS_TOKEN, "BWS_ACCESS_TOKEN", "bitwarden"),
        require_(e.BWS_PROJECT_ID, "BWS_PROJECT_ID", "bitwarden"),
      )
      break
    default:
      provider = new BuiltinKeyProvider()
  }
  return provider
}

export function __resetKeyProvider(): void {
  provider = undefined
}
