import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { stages } from "../../../scripts/dockerfile-version.test-support"
import { WebuiNginx } from "./nginx-conf"

const ROOT = path.join(import.meta.dir, "..", "..", "..")
const CHAINGUARD_NGINX = /^FROM cgr\.dev\/chainguard\/nginx@sha256:[0-9a-f]{64} AS runtime$/
const ENTRYPOINT = "/usr/local/bin/ellmgate-webui"

export function describeWebuiImage(dockerfile: string): void {
  const text = readFileSync(path.join(ROOT, dockerfile), "utf8")
  const [build = [], runtime = []] = stages(text)

  describe(`${dockerfile} reads its settings at container start`, () => {
    it("bakes no deployment value into the image: the version is the only build argument", () => {
      const args = [...build, ...runtime].filter((line) => line.startsWith("ARG "))
      expect(args.every((line) => line === "ARG ELLMGATE_VERSION")).toBe(true)
      expect(text).not.toMatch(/VITE_ELLMGATE_|ELLMGATE_WEBUI_/)
    })

    it("compiles the tested start-up renderer after the WebUI build", () => {
      const built = build.findIndex((line) => line.includes("bun run build"))
      const compiled = build.findIndex((line) => line.includes("deploy/container-main.ts"))
      expect(built).toBeGreaterThan(-1)
      expect(compiled).toBeGreaterThan(built)
      expect(build[compiled]).toContain("--compile")
      expect(build[compiled]).toContain("--outfile /out/ellmgate-webui")
    })

    it("runs nginx on the digest-pinned Chainguard image as its non-root user", () => {
      expect(runtime[0]).toMatch(CHAINGUARD_NGINX)
      expect(runtime).toContain("USER 65532:65532")
      expect(runtime.some((line) => line.startsWith("RUN "))).toBe(false)
    })

    it("serves the bundle from the image root and renders into a directory the nginx user owns", () => {
      expect(runtime).toContain(`COPY --from=build /app/packages/webui/dist ${WebuiNginx.HTML_ROOT}`)
      expect(runtime).toContain("COPY --from=build /rootfs/ /")
      expect(build.some((line) => line.includes(`-o 65532 -g 65532 /rootfs${WebuiNginx.RUNTIME_DIR}`))).toBe(true)
    })

    it("starts through the renderer and checks health with it, with no shell", () => {
      expect(runtime).toContain(`COPY --from=build /out/ellmgate-webui ${ENTRYPOINT}`)
      expect(runtime).toContain(`ENTRYPOINT ["${ENTRYPOINT}"]`)
      const health = runtime.find((line) => line.startsWith("HEALTHCHECK")) ?? ""
      expect(health).toContain(`CMD ["${ENTRYPOINT}", "health"]`)
      expect(runtime).toContain(`EXPOSE ${WebuiNginx.LISTEN_PORT}`)
    })
  })
}
