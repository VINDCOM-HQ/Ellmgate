import { describe, expect, test } from "bun:test"
import { activationFailureReply } from "./activation-failure"
import {
  ActivationContractError,
  ActivationHttpError,
  ActivationTransportError,
  activationTransportText,
} from "./activation-http"

const FALLBACK = { status: 400, error: "Activation credentials are unavailable." }

describe("activationFailureReply", () => {
  test("answers the fixed text of a typed activation refusal", () => {
    const reply = activationFailureReply(new ActivationHttpError(409, null), FALLBACK)
    expect(reply).toEqual({ status: 409, error: "This licence key is already bound to another deployment." })
  })

  test("answers the fixed text of each transport failure code", () => {
    for (const failure of ["timeout", "dns", "refused", "network", "tls", "invalid_url", "unreachable"] as const) {
      expect(activationFailureReply(new ActivationTransportError(failure), FALLBACK)).toEqual({
        status: 502,
        error: activationTransportText(failure),
      })
    }
  })

  test("never forwards the text of an unknown error", () => {
    const reply = activationFailureReply(new Error("connect ECONNREFUSED 10.0.0.5:5100 secret-host"), FALLBACK)
    expect(reply).toEqual(FALLBACK)
    expect(
      JSON.stringify(activationFailureReply(new ActivationContractError("license activate"), FALLBACK)),
    ).not.toContain("license activate")
  })
})
