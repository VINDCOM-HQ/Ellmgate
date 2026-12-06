import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import {
  ENGINE_PASSWORD_BYTES,
  ENGINE_PASSWORD_ENV,
  ENGINE_UNIX_ANNOUNCE_PREFIX,
  ENGINE_USERNAME,
  ENGINE_USERNAME_ENV,
  engineLaunchEnv,
  engineListeningPort,
  engineTcpArguments,
} from "./engine-launch.js"

const Contract = z.strictObject({
  username: z.string(),
  env: z.strictObject({ username: z.string(), password: z.string() }),
  password: z.strictObject({ randomBytes: z.number().int(), encoding: z.literal("hex"), length: z.number().int() }),
  tcpArguments: z.array(z.string()),
  unixArguments: z.array(z.string()),
  announce: z.strictObject({
    tcpPattern: z.string(),
    unixPrefix: z.string(),
    valid: z.array(z.strictObject({ line: z.string(), port: z.number().int() })).min(1),
    invalid: z.array(z.string()).min(1),
  }),
})

const CONTRACT = Contract.parse(
  JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "contract", "engine-launch.contract.json"), "utf8")),
)

describe("engine launch contract", () => {
  it("names the same user, environment and password size", () => {
    expect(ENGINE_USERNAME).toBe(CONTRACT.username)
    expect(ENGINE_USERNAME_ENV).toBe(CONTRACT.env.username)
    expect(ENGINE_PASSWORD_ENV).toBe(CONTRACT.env.password)
    expect(ENGINE_PASSWORD_BYTES).toBe(CONTRACT.password.randomBytes)
    expect(ENGINE_PASSWORD_BYTES * 2).toBe(CONTRACT.password.length)
    expect(engineLaunchEnv("pw")).toEqual({ [CONTRACT.env.username]: CONTRACT.username, [CONTRACT.env.password]: "pw" })
    expect(Object.keys(engineLaunchEnv("pw"))).toEqual([CONTRACT.env.username, CONTRACT.env.password])
  })

  it("starts the engine on a free loopback port", () => {
    expect(engineTcpArguments()).toEqual(CONTRACT.tcpArguments)
    expect(ENGINE_UNIX_ANNOUNCE_PREFIX).toBe(CONTRACT.announce.unixPrefix)
  })

  it("reads the announce line exactly as published", () => {
    for (const { line, port } of CONTRACT.announce.valid) {
      expect(engineListeningPort(line)).toBe(port)
      expect(engineListeningPort(`${line}\r`)).toBe(port)
    }
    for (const line of CONTRACT.announce.invalid) expect(engineListeningPort(line)).toBeUndefined()
  })
})
