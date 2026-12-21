import { describe, expect, it } from "bun:test"
import { createKeyRotation, type RotationState } from "./integration-key-rotation"

function fixture(request: (overlap: number) => Promise<Response>) {
  let state: RotationState = { pending: false, token: null, error: "", closed: false }
  const rotation = createKeyRotation(request, (next) => { state = next })
  return { rotation, state: () => state }
}
const success = () => Response.json({ data: { plaintextToken: "fixture-replacement" } })

describe("integration key rotation dialog state", () => {
  it("cancels without making a rotation request", async () => {
    let calls = 0
    const f = fixture(async () => { calls++; return success() })
    expect(f.rotation.close()).toBe(true)
    expect(await f.rotation.confirm(1800)).toBe(false)
    expect(calls).toBe(0)
    expect(f.state().token).toBeNull()
  })
  it("reveals the new key only after confirmation and clears it on close", async () => {
    let overlap = -1
    const f = fixture(async (value) => { overlap = value; return success() })
    expect(f.state().token).toBeNull()
    expect(await f.rotation.confirm(3600)).toBe(true)
    expect(overlap).toBe(3600)
    expect(f.state().token).toBe("fixture-replacement")
    expect(await f.rotation.confirm(3600)).toBe(false)
    expect(f.rotation.close()).toBe(true)
    expect(f.state().token).toBeNull()
  })
  it("blocks double submission and dismissal during rotation", async () => {
    let finish!: (response: Response) => void
    let calls = 0
    const f = fixture(() => { calls++; return new Promise((resolve) => { finish = resolve }) })
    const first = f.rotation.confirm(0)
    expect(f.state().pending).toBe(true)
    expect(f.rotation.close()).toBe(false)
    expect(await f.rotation.confirm(0)).toBe(false)
    finish(success())
    expect(await first).toBe(true)
    expect(calls).toBe(1)
    expect(f.state().pending).toBe(false)
  })
  it("keeps a failed confirmation open and allows retry", async () => {
    let calls = 0
    const f = fixture(async () => ++calls === 1 ? new Response(null, { status: 409 }) : success())
    expect(await f.rotation.confirm(1800)).toBe(false)
    expect(f.state().closed).toBe(false)
    expect(f.state().error).toContain("Rotation failed")
    expect(f.state().token).toBeNull()
    expect(await f.rotation.confirm(1800)).toBe(true)
    expect(f.state().error).toBe("")
  })
  it("does not echo response bodies or transport errors into the dialog", async () => {
    const f = fixture(async () => { throw new Error("private upstream detail") })
    expect(await f.rotation.confirm(1800)).toBe(false)
    expect(f.state().error).not.toContain("private upstream detail")
    expect(f.state().pending).toBe(false)
    expect(f.state().token).toBeNull()
  })
})
