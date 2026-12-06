import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

const VERSION_ARG = "ARG ELLMGATE_VERSION"
const VERSION_LABEL = 'LABEL org.opencontainers.image.version="${ELLMGATE_VERSION}"'
const CONSOLE_VERSION_ENV = "ENV ADMIN_CONSOLE_VERSION=${ELLMGATE_VERSION}"

export type DockerfileSet = {
  readonly name: string
  readonly root: string
  readonly patterns: readonly string[]
  readonly required: readonly string[]
}

function dockerfiles(set: DockerfileSet): readonly string[] {
  const found = set.patterns.flatMap((pattern) => [
    ...new Bun.Glob(pattern).scanSync({ cwd: set.root, onlyFiles: true }),
  ])
  return [...new Set(found.map((file) => file.replace(/\\/g, "/")))].sort()
}

function instructions(text: string): readonly string[] {
  return text
    .replace(/\\\r?\n\s*/g, " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
}

export function stages(text: string): readonly (readonly string[])[] {
  return instructions(text).reduce<readonly (readonly string[])[]>(
    (all, line) =>
      line.startsWith("FROM ") ? [...all, [line]] : [...all.slice(0, -1), [...(all[all.length - 1] ?? []), line]],
    [],
  )
}

export function describeImageVersions(set: DockerfileSet): void {
  const files = dockerfiles(set)
  const read = (file: string) => readFileSync(path.join(set.root, file), "utf8")

  describe(`${set.name} container image versions`, () => {
    it("finds every shipped Dockerfile", () => {
      for (const file of set.required.filter((name) => existsSync(path.join(set.root, name)))) {
        expect(files).toContain(file)
      }
    })

    it("labels the final stage of every image with the build version", () => {
      for (const file of files) {
        const last = stages(read(file)).at(-1) ?? []
        expect({ file, arg: last.includes(VERSION_ARG), label: last.includes(VERSION_LABEL) }).toEqual({
          file,
          arg: true,
          label: true,
        })
      }
    })

    it("stamps every Rust build with the version before cargo runs", () => {
      for (const file of files) {
        for (const stage of stages(read(file))) {
          const firstBuild = stage.findIndex((line) => line.startsWith("RUN ") && line.includes("cargo build"))
          if (firstBuild === -1) continue
          expect({ file, stamped: stage.slice(0, firstBuild).includes(VERSION_ARG) }).toEqual({ file, stamped: true })
        }
      }
    })

    it("hands the version to the admin console at run time", () => {
      for (const file of files.filter((name) => name.endsWith("admin-console/Dockerfile"))) {
        const last = stages(read(file)).at(-1) ?? []
        expect({ file, env: last.includes(CONSOLE_VERSION_ENV) }).toEqual({ file, env: true })
      }
    })
  })
}
