import { describe, expect, test } from "bun:test"
import { addCertificate, rejectionMessage, removeCertificate } from "./trusted-ca-form"

const PEM = "-----BEGIN CERTIFICATE-----\nQUFBQQ==\n-----END CERTIFICATE-----\n"

describe("trusted certificate form", () => {
  test("adds a pasted certificate in canonical form once", () => {
    const first = addCertificate([], PEM.replaceAll("\n", "\r\n"))
    expect(first).toEqual({ ok: true, certificates: [PEM] })
    expect(addCertificate([PEM], PEM)).toEqual({ ok: false, message: "That certificate is already in the list." })
  })

  test("explains why a paste cannot be used", () => {
    expect(addCertificate([], "")).toEqual({ ok: false, message: "Paste one PEM certificate." })
    expect(addCertificate([], "hello")).toEqual({
      ok: false,
      message: "Paste one PEM certificate that starts with -----BEGIN CERTIFICATE-----.",
    })
    expect(addCertificate([], `${PEM}${PEM}`)).toEqual({ ok: false, message: "Paste one certificate at a time." })
    const full = Array.from({ length: 10 }, (_, index) => `${PEM}${index}`)
    expect(addCertificate(full, PEM)).toEqual({
      ok: false,
      message: "At most 10 certificate authorities can be trusted.",
    })
  })

  test("removes a certificate by position", () => {
    expect(removeCertificate(["a", "b", "c"], 1)).toEqual(["a", "c"])
  })
})

describe("trusted certificate refusals", () => {
  test("map every stable code to fixed text naming the certificate", () => {
    expect(rejectionMessage({ error: "x", code: "ca_expired", index: 1 })).toBe("Certificate 2 has expired.")
    expect(rejectionMessage({ error: "x", code: "ca_not_ca", index: 0 })).toBe(
      "Certificate 1 is not a certificate authority (CA:true).",
    )
    expect(rejectionMessage({ error: "x", code: "ca_not_yet_valid", index: 0 })).toBe("Certificate 1 is not valid yet.")
    expect(rejectionMessage({ error: "x", code: "ca_unparseable", index: 2 })).toBe(
      "Certificate 3 is not a readable PEM certificate.",
    )
    expect(rejectionMessage({ error: "x", code: "ca_too_large", index: 0 })).toBe("Certificate 1 is too large.")
    expect(rejectionMessage({ error: "x", code: "ca_too_many", index: null })).toBe(
      "At most 10 certificate authorities can be trusted.",
    )
  })

  test("never shows server text for an unknown body", () => {
    expect(rejectionMessage({ error: "Certificate 1 is evil <script>", code: "other", index: 0 })).toBeNull()
    expect(rejectionMessage("text")).toBeNull()
  })
})
