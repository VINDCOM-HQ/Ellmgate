import { describe, expect, test } from "bun:test"
import type { AgentConfigSignInput } from "./config-signing-keys"

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false

const onlyUnboundTypes: Exact<AgentConfigSignInput["typ"], "bootstrap" | "config"> = true

describe("signAgentConfigResponse typ", () => {
  test("accepts only bootstrap and config, so bound types must use the audience-requiring signers", () => {
    expect(onlyUnboundTypes).toBe(true)
  })
})
