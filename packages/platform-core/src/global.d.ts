declare module "@azure/identity" {
  export interface TokenCredential {
    getToken(scopes: string | string[]): Promise<{ token: string; expiresOnTimestamp: number } | null>
  }

  export class DefaultAzureCredential implements TokenCredential {
    constructor(options?: Record<string, unknown>)
    getToken(scopes: string | string[]): Promise<{ token: string; expiresOnTimestamp: number } | null>
  }
}

declare module "@azure/keyvault-secrets" {
  import type { TokenCredential } from "@azure/identity"

  export interface KeyVaultSecret {
    value?: string
  }

  export interface GetSecretOptions {
    version?: string
  }

  export class SecretClient {
    constructor(vaultUrl: string, credential: TokenCredential, options?: Record<string, unknown>)
    getSecret(secretName: string, options?: GetSecretOptions): Promise<KeyVaultSecret>
  }
}

declare module "@aws-sdk/client-secrets-manager" {
  export interface SecretsManagerClientConfig {
    region?: string
  }

  export class SecretsManagerClient {
    constructor(config?: SecretsManagerClientConfig)
    send(command: GetSecretValueCommand): Promise<GetSecretValueCommandOutput>
  }

  export interface GetSecretValueCommandInput {
    SecretId: string
    VersionId?: string
    VersionStage?: string
  }

  export interface GetSecretValueCommandOutput {
    SecretString?: string
    SecretBinary?: Uint8Array
  }

  export class GetSecretValueCommand {
    constructor(input: GetSecretValueCommandInput)
  }
}

declare module "@google-cloud/secret-manager" {
  export interface AccessSecretVersionRequest {
    name: string
  }

  export interface SecretPayload {
    data?: string | Uint8Array | null
  }

  export interface AccessSecretVersionResponse {
    payload?: SecretPayload | null
  }

  export class SecretManagerServiceClient {
    constructor(options?: Record<string, unknown>)
    accessSecretVersion(request: AccessSecretVersionRequest): Promise<[AccessSecretVersionResponse, unknown?, unknown?]>
  }
}
