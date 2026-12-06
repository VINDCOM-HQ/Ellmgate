import { describe, expect, it } from "bun:test"
import { socketBase } from "./socket-folder"

const osFolder = () => "/run/user/501"

describe("socketBase", () => {
  it("takes the folder from the operating system in a release build, ignoring XDG_RUNTIME_DIR", () => {
    expect(socketBase("release", { XDG_RUNTIME_DIR: "/tmp/attacker" }, osFolder)).toBe("/run/user/501")
  })

  it("keeps XDG_RUNTIME_DIR and falls back to /tmp in a development build", () => {
    expect(socketBase("development", { XDG_RUNTIME_DIR: "/tmp/dev" }, osFolder)).toBe("/tmp/dev")
    expect(socketBase("development", {}, osFolder)).toBe("/tmp")
  })
})
