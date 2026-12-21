import { describe, it, expect } from "bun:test"
import { VaultKeyProvider } from "./vault"
import { AzureKeyVaultProvider } from "./azure-kv"
import { OnePasswordKeyProvider } from "./onepassword"
import { BitwardenKeyProvider } from "./bitwarden"
import { AwsKmsKeyProvider } from "./aws-kms"
import { deriveSigningKey } from "./sigv4"

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

function jsonFetch(handler: (url: string, init: RequestInit) => unknown): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) =>
    new Response(JSON.stringify(handler(String(url), init!)), { status: 200 })) as unknown as typeof fetch
}

const DEK = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"

describe("VaultKeyProvider", () => {
  it("wraps and unwraps via the Transit endpoints with the vault token", async () => {
    let seen: { url: string; init: RequestInit } | undefined
    const f = jsonFetch((url, init) => {
      seen = { url, init }
      if (url.endsWith("/encrypt/mykey")) return { data: { ciphertext: "vault:v1:CT" } }
      return { data: { plaintext: btoa(DEK) } }
    })
    const p = new VaultKeyProvider("https://vault.example.com/", "tok", "mykey", f)
    expect(await p.wrapDek(DEK, "t")).toBe("vault:v1:CT")
    expect(seen?.url).toBe("https://vault.example.com/v1/transit/encrypt/mykey")
    expect((seen?.init.headers as Record<string, string>)["x-vault-token"]).toBe("tok")
    expect(await p.unwrapDek("vault:v1:CT", "t")).toBe(DEK)
  })
})

describe("AzureKeyVaultProvider", () => {
  it("wraps and unwraps via wrapkey/unwrapkey with a bearer token", async () => {
    const f = jsonFetch((url) => {
      if (url.includes("/wrapkey")) return { value: "CT_B64URL" }
      return { value: btoa(DEK).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") }
    })
    const p = new AzureKeyVaultProvider("https://v.vault.azure.net/keys/k/1", "aad-token", f)
    expect(await p.wrapDek(DEK, "t")).toBe("CT_B64URL")
    expect(await p.unwrapDek("CT_B64URL", "t")).toBe(DEK)
  })
})

describe("OnePasswordKeyProvider", () => {
  it("stores the DEK as an item and reads it back by id", async () => {
    const f = jsonFetch((url, init) => {
      if (init.method === "POST") return { id: "item-123" }
      expect(url).toContain("/items/item-123")
      return { id: "item-123", fields: [{ id: "credential", label: "dek", value: DEK }] }
    })
    const p = new OnePasswordKeyProvider("https://op.example.com", "tok", "vault-1", f)
    const ref = await p.wrapDek(DEK, "tenant-1")
    expect(ref).toBe("item-123")
    expect(await p.unwrapDek(ref, "tenant-1")).toBe(DEK)
  })
})

describe("BitwardenKeyProvider", () => {
  it("stores the DEK as a secret and reads it back by id", async () => {
    const f = jsonFetch((_url, init) => (init.method === "POST" ? { id: "sec-9" } : { value: DEK }))
    const p = new BitwardenKeyProvider("https://bws.example.com", "tok", "proj-1", f)
    const ref = await p.wrapDek(DEK, "tenant-1")
    expect(ref).toBe("sec-9")
    expect(await p.unwrapDek(ref, "tenant-1")).toBe(DEK)
  })
})

describe("AwsKmsKeyProvider", () => {
  it("wraps via Encrypt with a signed request and unwraps via Decrypt", async () => {
    let seen: { url: string; init: RequestInit } | undefined
    const f = jsonFetch((url, init) => {
      seen = { url, init }
      const target = (init.headers as Record<string, string>)["x-amz-target"]
      return target === "TrentService.Encrypt" ? { CiphertextBlob: "AWS_CT" } : { Plaintext: btoa(DEK) }
    })
    const p = new AwsKmsKeyProvider(
      { keyId: "key-1", region: "us-east-1", accessKeyId: "AKIA", secretAccessKey: "SECRET" },
      f,
      () => new Date("2020-01-01T00:00:00.000Z"),
    )
    expect(await p.wrapDek(DEK, "t")).toBe("AWS_CT")
    expect(seen?.url).toBe("https://kms.us-east-1.amazonaws.com/")
    const headers = seen?.init.headers as Record<string, string>
    expect(headers.host).toBe("kms.us-east-1.amazonaws.com")
    expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA\//)
    expect(headers["x-amz-date"]).toBe("20200101T000000Z")
    expect(await p.unwrapDek("AWS_CT", "t")).toBe(DEK)
  })

  it("derives the SigV4 signing key matching AWS's published vector", async () => {
    const key = await deriveSigningKey("wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "20150830", "us-east-1", "iam")
    expect(hex(new Uint8Array(key))).toBe("c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9")
  })
})

describe("key provider replies and identification", () => {
  const providers = (f: typeof fetch) => [
    new VaultKeyProvider("https://vault.example.com", "tok", "k", f),
    new AzureKeyVaultProvider("https://v.vault.azure.net/keys/k/1", "aad", f),
    new OnePasswordKeyProvider("https://op.example.com", "tok", "vault-1", f),
    new BitwardenKeyProvider("https://bws.example.com", "tok", "proj-1", f),
    new AwsKmsKeyProvider({ keyId: "k", region: "us-east-1", accessKeyId: "AKIA", secretAccessKey: "S" }, f),
  ]

  it("sends the console User-Agent and asks for JSON on every call", async () => {
    const seen: Record<string, string>[] = []
    const f = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(init?.headers as Record<string, string>)
      return new Response("{}", { status: 200 })
    }) as unknown as typeof fetch
    for (const provider of providers(f)) await provider.wrapDek(DEK, "t").catch(() => undefined)
    expect(seen).toHaveLength(5)
    for (const headers of seen) {
      expect(headers["user-agent"]).toMatch(/^Ellmgate-Admin-Console\//)
      expect(headers.accept).toBe("application/json")
    }
  })

  it("refuses a reply larger than the cap", async () => {
    const f = (async () =>
      new Response(`{"value":"${"a".repeat(70_000)}"}`, { status: 200 })) as unknown as typeof fetch
    for (const provider of providers(f)) {
      await expect(provider.wrapDek(DEK, "t")).rejects.toThrow("larger than")
    }
  })

  it("refuses a reply that is not the provider's JSON shape", async () => {
    const f = (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch
    for (const provider of providers(f)) {
      await expect(provider.wrapDek(DEK, "t")).rejects.toThrow("unreadable reply")
    }
    const wrongType = (async () =>
      new Response(JSON.stringify({ id: 7, value: 7, data: { ciphertext: 7 }, CiphertextBlob: 7 }), {
        status: 200,
      })) as unknown as typeof fetch
    for (const provider of providers(wrongType)) {
      await expect(provider.wrapDek(DEK, "t")).rejects.toThrow("unreadable reply")
    }
  })
})

describe("key provider transport", () => {
  it("rejects plaintext before invoking a provider client outside development", async () => {
    const previous = process.env.ELLMGATE_ENV
    delete process.env.ELLMGATE_ENV
    let called = false
    const client = jsonFetch(() => {
      called = true
      return {}
    })
    try {
      const providers = [
        new VaultKeyProvider("http://localhost:8200", "fixture", "key", client),
        new AzureKeyVaultProvider("http://localhost:8200/key", "fixture", client),
        new OnePasswordKeyProvider("http://localhost:8200", "fixture", "vault", client),
        new BitwardenKeyProvider("http://localhost:8200", "fixture", "project", client),
      ]
      for (const provider of providers) await expect(provider.wrapDek(DEK, "fixture")).rejects.toThrow("HTTPS")
      expect(called).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.ELLMGATE_ENV
      else process.env.ELLMGATE_ENV = previous
    }
  })
  it("rejects redirects before key-provider credentials can follow them", async () => {
    const client = jsonFetch((_url, init) => {
      expect(init.redirect).toBe("error")
      return { data: { ciphertext: "fixture" } }
    })
    await new VaultKeyProvider("https://vault.example.com", "fixture", "key", client).wrapDek(DEK, "fixture")
  })
})
