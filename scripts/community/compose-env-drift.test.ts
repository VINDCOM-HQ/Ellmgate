import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { composeVariables, envExampleKeys, requiredKeysWithoutMarker } from "./compose-env"

const REPO_ROOT = join(import.meta.dir, "..", "..")
const composeText = readFileSync(join(REPO_ROOT, "docker-compose.yml"), "utf8")
const envText = readFileSync(join(REPO_ROOT, ".env.example"), "utf8")
const variables = composeVariables(composeText)
const keys = envExampleKeys(envText)

describe("compose-env helpers", () => {
  it("collects names, marks :? as required and ignores $$-escaped container references", () => {
    const sample = [
      "image: ${IMAGE:-x}:${TAG:?TAG must be set}",
      "url: postgres://u:${PW:-${ROOT_PW:?set it}}@db",
      'cmd: if [ -z "$${INNER}" ]; then x; fi',
    ].join("\n")
    expect(composeVariables(sample)).toEqual([
      { name: "IMAGE", required: false },
      { name: "PW", required: false },
      { name: "ROOT_PW", required: true },
      { name: "TAG", required: true },
    ])
  })

  it("reads set and commented keys from an env example", () => {
    expect(envExampleKeys("A=1\n# B=2\n#C=\n# note D=1\nlower=1\n")).toEqual(["A", "B", "C"])
  })

  it("flags a required key with no REQUIRED marker in the comment block above it", () => {
    const text = "# REQUIRED — a\nA=\n\n# optional\nB=\n"
    expect(requiredKeysWithoutMarker(text, ["A", "B", "C"])).toEqual(["B", "C"])
  })
})

describe(".env.example matches docker-compose.yml", () => {
  it("documents every variable compose reads", () => {
    expect(variables.map((variable) => variable.name).filter((name) => !keys.includes(name))).toEqual([])
  })

  it("documents no variable that compose never reads", () => {
    const names = new Set(variables.map((variable) => variable.name))
    expect(keys.filter((key) => !names.has(key))).toEqual([])
  })

  it("marks every :? variable REQUIRED and leaves it unset", () => {
    const required = variables.filter((variable) => variable.required).map((variable) => variable.name)
    expect(required).toContain("DOCKER_TAG")
    expect(requiredKeysWithoutMarker(envText, required)).toEqual([])
    const preset = required.filter((name) => new RegExp(`^${name}=.+$`, "m").test(envText))
    expect(preset).toEqual([])
  })

  it("defaults no image to a mutable latest tag and pins Postgres by digest", () => {
    expect(composeText).not.toContain(":-latest")
    expect(composeText).not.toMatch(/pgvector\/pgvector:pg17(?!@sha256:[0-9a-f]{64})/)
  })

  it("ships no vendor activation service, HiveMind CA default or private-tree reference", () => {
    for (const text of [composeText, envText]) {
      expect(text).not.toMatch(
        /activation-server|POSTGRES_ACTIVATION|ADMIN_API_KEY_HASH|LICENSE_SIGNING_KEY|MASTER_SECRET/i,
      )
      expect(text).not.toContain("hivemind-courier-ca")
      expect(text).not.toMatch(/(?<![\w.-])priv\//)
    }
    expect(composeText).not.toContain("ACTIVATION_SERVER_URL")
    expect(envText).not.toContain("ACTIVATION_SERVER_URL")
  })

  it("keeps the Enterprise HiveMind image ref out of the Community release example", () => {
    const releaseText = readFileSync(join(REPO_ROOT, ".env.release.example"), "utf8")
    expect(releaseText).not.toMatch(/HIVEMIND/i)
    expect(envExampleKeys(releaseText)).toEqual([
      "ADMIN_CONSOLE_IMAGE_REF",
      "DOCKER_TAG",
      "GATEWAY_IMAGE_REF",
      "RELEASE_CANDIDATE_ID",
      "RELEASE_SOURCE_SHA",
    ])
  })
})

function repoText(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8")
}

function serviceEnvironmentNames(compose: string, service: string): string[] {
  const parsed = Bun.YAML.parse(compose) as {
    services?: Record<string, { environment?: readonly string[] }>
  }
  return (parsed.services?.[service]?.environment ?? []).map((entry) => entry.split("=")[0] ?? "").sort()
}

describe("package env examples document what their Compose files read", () => {
  const consoleKeys = envExampleKeys(repoText("packages/admin-console/.env.example"))

  for (const file of ["packages/admin-console/docker-compose.yml", "packages/admin-console/docker-compose.swarm.yml"]) {
    it(`packages/admin-console/.env.example documents every variable ${file} reads`, () => {
      const names = composeVariables(repoText(file)).map((variable) => variable.name)
      expect(names.filter((name) => !consoleKeys.includes(name))).toEqual([])
    })
  }

  it("packages/gateway/.env.example documents every setting the root Compose file passes to the gateway", () => {
    const gatewayKeys = envExampleKeys(repoText("packages/gateway/.env.example"))
    const passed = serviceEnvironmentNames(composeText, "gateway")
    expect(passed.length).toBeGreaterThan(0)
    expect(passed.filter((name) => !gatewayKeys.includes(name))).toEqual([])
  })
})

type PackageService = {
  image?: string
  command?: readonly string[]
  environment?: readonly string[] | Record<string, string>
  volumes?: readonly string[]
  configs?: readonly { source: string; target: string }[]
  secrets?: readonly { source: string; target: string }[]
}

type PackageCompose = {
  services: Record<string, PackageService>
  configs?: Record<string, { file: string }>
  secrets?: Record<string, { file: string }>
}

const PACKAGE_COMPOSE_FILES = [
  "packages/admin-console/docker-compose.yml",
  "packages/admin-console/docker-compose.swarm.yml",
] as const

function packageCompose(path: string): PackageCompose {
  return Bun.YAML.parse(repoText(path)) as PackageCompose
}

function environmentMap(service: PackageService): Record<string, string> {
  const environment = service.environment ?? []
  if (!Array.isArray(environment)) return { ...environment }
  return Object.fromEntries(
    (environment as readonly string[]).map((entry) => {
      const at = entry.indexOf("=")
      return [entry.slice(0, at), entry.slice(at + 1)]
    }),
  )
}

function mountedFiles(compose: PackageCompose, service: PackageService): Record<string, string> {
  const binds = (service.volumes ?? [])
    .map((volume) => /^(.+?):(\/[^:]+)(?::[A-Za-z,]+)?$/.exec(volume))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => [match[2] ?? "", match[1] ?? ""])
  const configs = (service.configs ?? []).map((entry) => [entry.target, compose.configs?.[entry.source]?.file ?? ""])
  const secrets = (service.secrets ?? []).map((entry) => [entry.target, compose.secrets?.[entry.source]?.file ?? ""])
  return Object.fromEntries([...binds, ...configs, ...secrets])
}

describe("package Compose files run the console the way the root stack does", () => {
  const packageEnvText = repoText("packages/admin-console/.env.example")

  for (const file of PACKAGE_COMPOSE_FILES) {
    const compose = packageCompose(file)
    const consoleService = compose.services["admin-console"] ?? {}
    const postgres = compose.services.postgres ?? {}
    const redis = compose.services.redis ?? {}

    it(`${file} connects as the admin_console role and leaves the superuser to the init script`, () => {
      const consoleEnv = environmentMap(consoleService)
      const postgresEnv = environmentMap(postgres)
      expect(consoleEnv.DATABASE_URL).toStartWith("postgresql://admin_console:")
      expect(consoleEnv.DATABASE_URL).toContain("${POSTGRES_ADMIN_CONSOLE_PASSWORD:-")
      expect(consoleEnv.POSTGRES_PASSWORD).toBeUndefined()
      expect(postgresEnv.POSTGRES_USER).toBe("postgres")
      expect(postgresEnv.POSTGRES_USER).not.toBe("admin_console")
      expect(mountedFiles(compose, postgres)["/docker-entrypoint-initdb.d/init-databases.sh"]).toBe(
        "../../docker/init-databases.sh",
      )
      expect(postgres.image).toMatch(/^docker\.io\/pgvector\/pgvector:pg17@sha256:[0-9a-f]{64}$/)
    })

    it(`${file} reaches Redis only over TLS with the deployment CA`, () => {
      const consoleEnv = environmentMap(consoleService)
      expect(consoleEnv.REDIS_URL).toBe("rediss://redis:6380")
      expect(consoleEnv.REQUIRE_REDIS_TLS).toBe("true")
      expect(consoleEnv.NODE_EXTRA_CA_CERTS).toBe("/app/certs/deployment-ca.crt")
      const command = redis.command ?? []
      expect(command[command.indexOf("--port") + 1]).toBe("0")
      expect(command[command.indexOf("--tls-port") + 1]).toBe("6380")
      const redisFiles = mountedFiles(compose, redis)
      const consoleFiles = mountedFiles(compose, consoleService)
      const redisTls = redisFiles["/tls"] ?? redisFiles["/tls/redis.key"] ?? ""
      const trust = consoleFiles["/app/certs"] ?? consoleFiles["/app/certs/deployment-ca.crt"] ?? ""
      expect(redisTls).toStartWith("${HOST_REDIS_CERTS_DIR:-../../certs/redis}")
      expect(trust).toStartWith("${HOST_TRUST_CERTS_DIR:-../../certs/trust}")
      expect(redis.image).toMatch(/^docker\.io\/library\/redis:7-alpine@sha256:[0-9a-f]{64}$/)
    })

    it(`${file} requires its secrets and release tag from the env file`, () => {
      const variables = composeVariables(repoText(file))
      const required = variables.filter((variable) => variable.required).map((variable) => variable.name)
      expect(required).toEqual(expect.arrayContaining(["DOCKER_TAG", "POSTGRES_PASSWORD", "ENCRYPTION_KEY"]))
      expect(requiredKeysWithoutMarker(packageEnvText, required)).toEqual([])
      expect(required.filter((name) => new RegExp(`^${name}=.+$`, "m").test(packageEnvText))).toEqual([])
      expect(consoleService.image).not.toContain(":-latest")
    })
  }
})
