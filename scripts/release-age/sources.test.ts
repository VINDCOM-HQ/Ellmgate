import { describe, expect, it } from "bun:test"
import type { Entry } from "./entries.ts"
import { imageLocation, releasedAt, type SourceOptions } from "./sources.ts"

const NOW = new Date("2026-12-04T00:00:00Z")
const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1"
const OTHER_SHA = "1111111111111111111111111111111111111111"
const DIGEST = `sha256:${"a".repeat(64)}`
const GH = "https://api.github.com/repos"

type Route = { httpStatus: number; body?: unknown; headers?: Record<string, string> }

function options(routes: Record<string, unknown | Route>, seen: string[] = []): SourceOptions {
  return {
    fetcher: async (url, init) => {
      seen.push(`${init?.method ?? "GET"} ${url}`)
      const route = routes[`${init?.method ?? "GET"} ${url}`] ?? routes[url]
      if (route === undefined) return new Response("", { status: 404 })
      if (typeof route === "object" && route !== null && "httpStatus" in route) {
        const { httpStatus, body, headers } = route as Route
        return new Response(body === undefined ? "" : JSON.stringify(body), { status: httpStatus, headers })
      }
      return Response.json(route)
    },
    pause: async () => {},
    now: NOW,
  }
}

function entry(overrides: Partial<Entry>): Entry {
  return { kind: "npm", name: "zod", version: "4.6.7", file: "bun.lock", ...overrides }
}

function day(date: Date | null): string | undefined {
  return date?.toISOString().slice(0, 10)
}

describe("packages", () => {
  it("dates npm versions and crates", async () => {
    const routes = {
      "https://registry.npmjs.org/@scope%2Fpkg": { time: { "1.0.0": "2026-11-01T00:00:00Z" } },
      "https://crates.io/api/v1/crates/tokio/1.54.1": {
        version: { created_at: "2026-10-01T00:00:00Z", yanked: false },
      },
    }
    expect(day(await releasedAt(entry({ name: "@scope/pkg", version: "1.0.0" }), options(routes)))).toBe("2026-11-01")
    expect(day(await releasedAt(entry({ kind: "crate", name: "tokio", version: "1.54.1" }), options(routes)))).toBe(
      "2026-10-01",
    )
  })

  it("refuses a yanked crate", async () => {
    const routes = {
      "https://crates.io/api/v1/crates/pin-project-lite/0.2.18": {
        version: { created_at: "2026-11-19T00:00:00Z", yanked: true },
      },
    }
    const crate = entry({ kind: "crate", name: "pin-project-lite", version: "0.2.18" })
    expect(await releasedAt(crate, options(routes))).toBeNull()
  })

  it("never dates an unverified source", async () => {
    expect(await releasedAt(entry({ kind: "unverified", version: "github:x/y" }), options({}))).toBeNull()
  })
})

describe("actions", () => {
  const action = entry({ kind: "action", name: "actions/checkout", version: SHA, hint: "v7.0.1" })
  const base = {
    [`${GH}/actions/checkout/git/ref/tags/v7.0.1`]: { object: { sha: SHA, type: "commit" } },
    [`${GH}/actions/checkout/commits/${SHA}`]: { commit: { committer: { date: "2026-10-01T00:00:00Z" } } },
    [`${GH}/actions/checkout/releases/tags/v7.0.1`]: { published_at: "2026-10-03T00:00:00Z" },
  }
  const quiet = [{ type: "WatchEvent", created_at: "2026-11-01T00:00:00Z", payload: {} }]

  it("dates a quiet tag by the later of its commit and its release", async () => {
    const routes = { ...base, [`${GH}/actions/checkout/events?per_page=100&page=1`]: quiet }
    expect(day(await releasedAt(action, options(routes)))).toBe("2026-10-03")
  })

  it("dates a tag created or moved inside the window by that event, whatever the commit says", async () => {
    const events = [{ type: "CreateEvent", created_at: "2026-12-02T00:00:00Z", payload: { ref: "v7.0.1" } }, ...quiet]
    const routes = { ...base, [`${GH}/actions/checkout/events?per_page=100&page=1`]: events }
    expect(day(await releasedAt(action, options(routes)))).toBe("2026-12-02")
  })

  it("refuses a pin whose comment does not resolve to the pinned commit or is missing", async () => {
    const moved = {
      ...base,
      [`${GH}/actions/checkout/git/ref/tags/v7.0.1`]: { object: { sha: OTHER_SHA, type: "commit" } },
    }
    expect(
      await releasedAt(
        action,
        options({ ...moved, [`${GH}/actions/checkout/compare/${SHA}...${OTHER_SHA}`]: { status: "diverged" } }),
      ),
    ).toBeNull()
    expect(await releasedAt({ ...action, hint: undefined }, options(base))).toBeNull()
  })

  it("peels annotated tags", async () => {
    const tagSha = "2222222222222222222222222222222222222222"
    const routes = {
      ...base,
      [`${GH}/actions/checkout/git/ref/tags/v7.0.1`]: { object: { sha: tagSha, type: "tag" } },
      [`${GH}/actions/checkout/git/tags/${tagSha}`]: { object: { sha: SHA, type: "commit" } },
      [`${GH}/actions/checkout/events?per_page=100&page=1`]: quiet,
    }
    expect(day(await releasedAt(action, options(routes)))).toBe("2026-10-03")
  })

  it("accepts a pinned commit that a moving ref has since moved past", async () => {
    const routes = {
      ...base,
      [`${GH}/actions/checkout/git/ref/tags/v7.0.1`]: { object: { sha: OTHER_SHA, type: "commit" } },
      [`${GH}/actions/checkout/compare/${SHA}...${OTHER_SHA}`]: { status: "ahead" },
      [`${GH}/actions/checkout/events?per_page=100&page=1`]: quiet,
    }
    expect(day(await releasedAt(action, options(routes)))).toBe("2026-10-03")
  })

  it("dates a commit pushed inside the window by its push", async () => {
    const pushed = [
      {
        type: "PushEvent",
        created_at: "2026-12-01T00:00:00Z",
        payload: { ref: "refs/heads/main", head: OTHER_SHA, commits: [{ sha: SHA }] },
      },
      ...quiet,
    ]
    const routes = { ...base, [`${GH}/actions/checkout/events?per_page=100&page=1`]: pushed }
    expect(day(await releasedAt(action, options(routes)))).toBe("2026-12-01")
  })

  it("trusts the commit date when a busy feed shows no change to the ref for at least a week", async () => {
    const busy = Array.from({ length: 100 }, () => ({
      type: "WatchEvent",
      created_at: "2026-11-25T00:00:00Z",
      payload: {},
    }))
    const routes = {
      ...base,
      [`${GH}/actions/checkout/events?per_page=100&page=1`]: busy,
      [`${GH}/actions/checkout/events?per_page=100&page=2`]: busy,
      [`${GH}/actions/checkout/events?per_page=100&page=3`]: busy,
    }
    expect(day(await releasedAt(action, options(routes)))).toBe("2026-10-03")
  })

  it("fails closed when the event feed does not reach back far enough", async () => {
    const busy = Array.from({ length: 100 }, () => ({
      type: "WatchEvent",
      created_at: "2026-12-03T00:00:00Z",
      payload: {},
    }))
    const routes = {
      ...base,
      [`${GH}/actions/checkout/events?per_page=100&page=1`]: busy,
      [`${GH}/actions/checkout/events?per_page=100&page=2`]: busy,
      [`${GH}/actions/checkout/events?per_page=100&page=3`]: busy,
    }
    expect(await releasedAt(action, options(routes))).toBeNull()
  })
})

describe("tools and providers", () => {
  it("dates releases, including prefixed tags in shared repositories", async () => {
    const routes = {
      [`${GH}/gitleaks/gitleaks/releases/tags/v8.30.1`]: { published_at: "2026-03-21T00:00:00Z" },
      [`${GH}/rustsec/rustsec/releases/tags/cargo-audit%2Fv0.22.2`]: { published_at: "2026-05-01T00:00:00Z" },
      [`${GH}/hashicorp/terraform-provider-azurerm/releases/tags/v5.11.0`]: { published_at: "2026-08-01T00:00:00Z" },
    }
    const tool = entry({ kind: "tool", name: "gitleaks/gitleaks", version: "8.30.1" })
    const prefixed = entry({ kind: "tool", name: "rustsec/rustsec", version: "0.22.2", hint: "cargo-audit" })
    const provider = entry({ kind: "provider", name: "registry.opentofu.org/hashicorp/azurerm", version: "5.11.0" })
    expect(day(await releasedAt(tool, options(routes)))).toBe("2026-03-21")
    expect(day(await releasedAt(prefixed, options(routes)))).toBe("2026-05-01")
    expect(day(await releasedAt(provider, options(routes)))).toBe("2026-08-01")
  })

  it("dates a tag-only tool by its commit once the event feed shows the tag is quiet", async () => {
    const routes = {
      [`${GH}/pgvector/pgvector/git/ref/tags/v0.8.0`]: { object: { sha: SHA, type: "commit" } },
      [`${GH}/pgvector/pgvector/events?per_page=100&page=1`]: [],
      [`${GH}/pgvector/pgvector/commits/${SHA}`]: { commit: { committer: { date: "2024-10-30T00:00:00Z" } } },
    }
    const tool = entry({ kind: "tool", name: "pgvector/pgvector", version: "0.8.0" })
    expect(day(await releasedAt(tool, options(routes)))).toBe("2024-10-30")
  })
})

describe("images", () => {
  const hub = "https://registry-1.docker.io/v2/library/postgres"
  const amd = `sha256:${"b".repeat(64)}`
  const arm = `sha256:${"d".repeat(64)}`
  const challenge = {
    httpStatus: 401,
    headers: {
      "www-authenticate":
        'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/postgres:pull"',
    },
  }
  const index = {
    [`HEAD ${hub}/manifests/${DIGEST}`]: challenge,
    "https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fpostgres%3Apull": {
      token: "t",
    },
    [`${hub}/manifests/${DIGEST}`]: {
      manifests: [
        { digest: amd, platform: { os: "linux", architecture: "amd64" } },
        { digest: arm, platform: { os: "linux", architecture: "arm64" } },
        { digest: `sha256:${"e".repeat(64)}`, platform: { os: "unknown", architecture: "unknown" } },
      ],
    },
    [`${hub}/manifests/${amd}`]: { config: { digest: "sha256:c1" } },
    [`${hub}/manifests/${arm}`]: { config: { digest: "sha256:c2" } },
    [`${hub}/blobs/sha256:c1`]: { created: "2026-09-09T00:00:00Z" },
    [`${hub}/blobs/sha256:c2`]: { created: "2026-11-30T00:00:00Z" },
  }
  const image = entry({ kind: "image", name: "postgres", version: DIGEST, hint: "17.6" })

  it("dates a multi-platform image by its newest platform build", async () => {
    expect(day(await releasedAt(image, options(index)))).toBe("2026-11-30")
  })

  it("uses Docker Hub's push time for the tag when it still points at the pinned digest", async () => {
    const routes = {
      ...index,
      [`${hub}/blobs/sha256:c2`]: { created: "2026-09-10T00:00:00Z" },
      "https://hub.docker.com/v2/namespaces/library/repositories/postgres/tags/17.6": {
        digest: DIGEST,
        tag_last_pushed: "2026-12-01T00:00:00Z",
      },
    }
    expect(day(await releasedAt(image, options(routes)))).toBe("2026-12-01")
  })

  it("refuses a 1970 build date when the registry records no upload time", async () => {
    const routes = {
      ...index,
      [`${hub}/blobs/sha256:c1`]: { created: "1970-01-01T00:00:00Z" },
      [`${hub}/blobs/sha256:c2`]: { created: "1970-01-01T00:00:00Z" },
    }
    expect(await releasedAt(image, options(routes))).toBeNull()
  })

  it("uses gcr.io upload times for reproducible images", async () => {
    const gcr = "https://gcr.io/v2/distroless/static"
    const routes = {
      [`${gcr}/manifests/${DIGEST}`]: { config: { digest: "sha256:c3" } },
      [`${gcr}/blobs/sha256:c3`]: { created: "1970-01-01T00:00:00Z" },
      [`${gcr}/tags/list`]: { manifest: { [DIGEST]: { timeUploadedMs: String(Date.parse("2026-10-20T00:00:00Z")) } } },
    }
    const distroless = entry({ kind: "image", name: "gcr.io/distroless/static", version: DIGEST, hint: "nonroot" })
    expect(day(await releasedAt(distroless, options(routes)))).toBe("2026-10-20")
  })

  it("locates images on Docker Hub and other registries", () => {
    expect(imageLocation("postgres")).toEqual({ registry: "registry-1.docker.io", repository: "library/postgres" })
    expect(imageLocation("docker.io/node")).toEqual({ registry: "registry-1.docker.io", repository: "library/node" })
    expect(imageLocation("oven/bun")).toEqual({ registry: "registry-1.docker.io", repository: "oven/bun" })
    expect(imageLocation("ghcr.io/a/b")).toEqual({ registry: "ghcr.io", repository: "a/b" })
  })
})
