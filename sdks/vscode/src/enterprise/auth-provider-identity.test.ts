import { describe, expect, it } from "bun:test"
import path from "path"
import { z } from "zod"
import { AUTH_PROVIDER_ID, AUTH_PROVIDER_MANIFEST_LABEL, authProviderLabel } from "./auth-provider-identity"

const Manifest = z.object({
  contributes: z.object({
    authentication: z.array(z.object({ id: z.string(), label: z.string() })),
  }),
})

const manifest = Manifest.parse(await Bun.file(path.join(import.meta.dir, "../../package.json")).json())

describe("sign-in provider identity", () => {
  it("contributes the provider id the extension registers", () => {
    expect(manifest.contributes.authentication).toEqual([{ id: AUTH_PROVIDER_ID, label: AUTH_PROVIDER_MANIFEST_LABEL }])
  })

  it("names no edition before activation, when the sign-in mode is not yet known", () => {
    expect(AUTH_PROVIDER_MANIFEST_LABEL).toBe("Ellmgate")
  })

  it("names Community when the console is the local issuer", () => {
    expect(authProviderLabel("local")).toBe("Ellmgate Community")
  })

  it("names Enterprise when the console delegates to an external identity provider", () => {
    expect(authProviderLabel("entra")).toBe("Ellmgate Enterprise")
    expect(authProviderLabel("oidc")).toBe("Ellmgate Enterprise")
  })
})
