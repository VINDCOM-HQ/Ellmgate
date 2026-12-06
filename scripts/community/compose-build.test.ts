import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

const REPO_ROOT = join(import.meta.dir, "..", "..")

const ServiceSchema = z.object({
  image: z.string(),
  build: z.object({ context: z.string(), dockerfile: z.string() }).strict().optional(),
})
const ComposeSchema = z.object({ services: z.record(z.string(), ServiceSchema.passthrough()) })

const compose = ComposeSchema.parse(Bun.YAML.parse(readFileSync(join(REPO_ROOT, "docker-compose.yml"), "utf8")))

const SOURCE_IMAGES = [
  { service: "admin-console", variable: "DOCKER_IMAGE_ADMIN_CONSOLE" },
  { service: "gateway", variable: "DOCKER_IMAGE_GATEWAY" },
  { service: "webui", variable: "DOCKER_IMAGE_WEBUI" },
] as const

const BUILT_ELSEWHERE = ["postgres", "redis", "searxng"] as const

function service(name: string): z.infer<typeof ServiceSchema> {
  const found = compose.services[name]
  if (!found) throw new Error(`docker-compose.yml has no ${name} service`)
  return found
}

describe("docker-compose.yml builds every Ellmgate image from this repository", () => {
  for (const { service: name, variable } of SOURCE_IMAGES) {
    it(`builds ${name} from packages/${name}/Dockerfile with the repository root as context`, () => {
      const build = service(name).build
      expect(build).toEqual({ context: ".", dockerfile: `packages/${name}/Dockerfile` })
      expect(existsSync(join(REPO_ROOT, `packages/${name}/Dockerfile`))).toBe(true)
    })

    it(`tags the ${name} build with ${variable} and DOCKER_TAG so a local name replaces the registry one`, () => {
      expect(service(name).image).toMatch(new RegExp(`^\\$\\{${variable}:-[^}]+\\}:\\$\\{DOCKER_TAG:\\?[^}]+\\}$`))
    })
  }

  for (const name of BUILT_ELSEWHERE) {
    it(`pulls ${name} by digest instead of building it, so pull --ignore-buildable fetches it`, () => {
      expect(service(name).build).toBeUndefined()
      expect(service(name).image).toMatch(/@sha256:[0-9a-f]{64}$/)
    })
  }

  it("builds each image from the same Dockerfile the Community image workflow uses", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/community-images.yml"), "utf8")
    expect(workflow).toContain('echo "dockerfile=${SOURCE_ROOT}/packages/${NAME}/Dockerfile"')
    expect(workflow).toContain("context: ${{ steps.source.outputs.root }}")
  })
})
