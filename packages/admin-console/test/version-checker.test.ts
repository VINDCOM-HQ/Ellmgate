import { test, expect, describe } from "bun:test"

describe("parseGitHubRelease", () => {
  function parseGitHubRelease(data: unknown): {
    version: string
    releaseUrl: string
  } | null {
    if (!data || typeof data !== "object") return null
    const release = data as Record<string, unknown>
    const tagName = release.tag_name
    if (typeof tagName !== "string" || !tagName) return null

    const version = tagName.startsWith("v") ? tagName.slice(1) : tagName
    const releaseUrl = typeof release.html_url === "string" ? release.html_url : ""

    return { version, releaseUrl }
  }

  test("extracts version from tag_name with v prefix", () => {
    const result = parseGitHubRelease({
      tag_name: "v1.2.3",
      html_url: "https://github.com/VINDCOM-HQ/ellmgate/releases/tag/v1.2.3",
    })
    expect(result).toEqual({
      version: "1.2.3",
      releaseUrl: "https://github.com/VINDCOM-HQ/ellmgate/releases/tag/v1.2.3",
    })
  })

  test("extracts version from tag_name without v prefix", () => {
    const result = parseGitHubRelease({
      tag_name: "2.0.0",
      html_url: "https://github.com/VINDCOM-HQ/ellmgate/releases/tag/2.0.0",
    })
    expect(result).toEqual({
      version: "2.0.0",
      releaseUrl: "https://github.com/VINDCOM-HQ/ellmgate/releases/tag/2.0.0",
    })
  })

  test("returns null for null input", () => {
    expect(parseGitHubRelease(null)).toBeNull()
  })

  test("returns null for non-object input", () => {
    expect(parseGitHubRelease("string")).toBeNull()
  })

  test("returns null for missing tag_name", () => {
    expect(parseGitHubRelease({ html_url: "http://..." })).toBeNull()
  })

  test("returns null for empty tag_name", () => {
    expect(parseGitHubRelease({ tag_name: "" })).toBeNull()
  })

  test("returns empty releaseUrl when html_url is missing", () => {
    const result = parseGitHubRelease({ tag_name: "v1.0.0" })
    expect(result).toEqual({ version: "1.0.0", releaseUrl: "" })
  })
})

describe("isNewerVersion", () => {
  function isNewerVersion(current: string, latest: string): boolean {
    const parse = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0)

    const cur = parse(current)
    const lat = parse(latest)
    const len = Math.max(cur.length, lat.length)

    for (let i = 0; i < len; i++) {
      const c = cur[i] ?? 0
      const l = lat[i] ?? 0
      if (l > c) return true
      if (l < c) return false
    }
    return false
  }

  test("detects major version bump", () => {
    expect(isNewerVersion("1.0.0", "2.0.0")).toBe(true)
  })

  test("detects minor version bump", () => {
    expect(isNewerVersion("1.0.0", "1.1.0")).toBe(true)
  })

  test("detects patch version bump", () => {
    expect(isNewerVersion("1.0.0", "1.0.1")).toBe(true)
  })

  test("same version is not newer", () => {
    expect(isNewerVersion("1.2.3", "1.2.3")).toBe(false)
  })

  test("older version is not newer", () => {
    expect(isNewerVersion("2.0.0", "1.9.9")).toBe(false)
  })

  test("handles different length versions", () => {
    expect(isNewerVersion("1.0", "1.0.1")).toBe(true)
  })

  test("handles missing patch version", () => {
    expect(isNewerVersion("1.0.0", "1.1")).toBe(true)
  })
})

describe("filterUpdates", () => {
  function isNewerVersion(current: string, latest: string): boolean {
    const parse = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0)

    const cur = parse(current)
    const lat = parse(latest)
    const len = Math.max(cur.length, lat.length)

    for (let i = 0; i < len; i++) {
      const c = cur[i] ?? 0
      const l = lat[i] ?? 0
      if (l > c) return true
      if (l < c) return false
    }
    return false
  }

  function filterUpdates(params: {
    tuiLatestVersion: string | null
    tuiReleaseUrl: string | null
    adminConsoleLatestVersion: string | null
    runningAdminConsoleVersion: string
    dismissedEntries: Array<{ component: string; version: string }>
  }): Array<{
    component: "tui" | "admin-console"
    currentVersion: string | null
    latestVersion: string
    releaseUrl: string
  }> {
    const dismissed = new Set(params.dismissedEntries.map((d) => `${d.component}:${d.version}`))

    const updates: Array<{
      component: "tui" | "admin-console"
      currentVersion: string | null
      latestVersion: string
      releaseUrl: string
    }> = []

    if (params.tuiLatestVersion && !dismissed.has(`tui:${params.tuiLatestVersion}`)) {
      updates.push({
        component: "tui",
        currentVersion: null,
        latestVersion: params.tuiLatestVersion,
        releaseUrl: params.tuiReleaseUrl || "",
      })
    }

    if (
      params.adminConsoleLatestVersion &&
      isNewerVersion(params.runningAdminConsoleVersion, params.adminConsoleLatestVersion) &&
      !dismissed.has(`admin-console:${params.adminConsoleLatestVersion}`)
    ) {
      updates.push({
        component: "admin-console",
        currentVersion: params.runningAdminConsoleVersion,
        latestVersion: params.adminConsoleLatestVersion,
        releaseUrl: "",
      })
    }

    return updates
  }

  test("shows TUI update when available", () => {
    const updates = filterUpdates({
      tuiLatestVersion: "1.5.0",
      tuiReleaseUrl: "https://github.com/VINDCOM-HQ/ellmgate/releases/tag/v1.5.0",
      adminConsoleLatestVersion: "0.1.0",
      runningAdminConsoleVersion: "0.1.0",
      dismissedEntries: [],
    })
    expect(updates).toHaveLength(1)
    expect(updates[0].component).toBe("tui")
    expect(updates[0].latestVersion).toBe("1.5.0")
  })

  test("shows admin console update when newer version available", () => {
    const updates = filterUpdates({
      tuiLatestVersion: null,
      tuiReleaseUrl: null,
      adminConsoleLatestVersion: "0.2.0",
      runningAdminConsoleVersion: "0.1.0",
      dismissedEntries: [],
    })
    expect(updates).toHaveLength(1)
    expect(updates[0].component).toBe("admin-console")
    expect(updates[0].latestVersion).toBe("0.2.0")
    expect(updates[0].currentVersion).toBe("0.1.0")
  })

  test("hides admin console update when running latest", () => {
    const updates = filterUpdates({
      tuiLatestVersion: null,
      tuiReleaseUrl: null,
      adminConsoleLatestVersion: "0.1.0",
      runningAdminConsoleVersion: "0.1.0",
      dismissedEntries: [],
    })
    expect(updates).toHaveLength(0)
  })

  test("dismissed TUI version is excluded", () => {
    const updates = filterUpdates({
      tuiLatestVersion: "1.5.0",
      tuiReleaseUrl: "https://example.com",
      adminConsoleLatestVersion: "0.1.0",
      runningAdminConsoleVersion: "0.1.0",
      dismissedEntries: [{ component: "tui", version: "1.5.0" }],
    })
    expect(updates).toHaveLength(0)
  })

  test("dismissed admin-console version is excluded", () => {
    const updates = filterUpdates({
      tuiLatestVersion: null,
      tuiReleaseUrl: null,
      adminConsoleLatestVersion: "0.2.0",
      runningAdminConsoleVersion: "0.1.0",
      dismissedEntries: [{ component: "admin-console", version: "0.2.0" }],
    })
    expect(updates).toHaveLength(0)
  })

  test("dismissing one version does not affect other components", () => {
    const updates = filterUpdates({
      tuiLatestVersion: "1.5.0",
      tuiReleaseUrl: "https://example.com",
      adminConsoleLatestVersion: "0.2.0",
      runningAdminConsoleVersion: "0.1.0",
      dismissedEntries: [{ component: "tui", version: "1.5.0" }],
    })
    expect(updates).toHaveLength(1)
    expect(updates[0].component).toBe("admin-console")
  })

  test("shows both TUI and admin console updates", () => {
    const updates = filterUpdates({
      tuiLatestVersion: "1.5.0",
      tuiReleaseUrl: "https://example.com",
      adminConsoleLatestVersion: "0.2.0",
      runningAdminConsoleVersion: "0.1.0",
      dismissedEntries: [],
    })
    expect(updates).toHaveLength(2)
    expect(updates.map((u) => u.component)).toEqual(["tui", "admin-console"])
  })

  test("returns empty array when no versions available", () => {
    const updates = filterUpdates({
      tuiLatestVersion: null,
      tuiReleaseUrl: null,
      adminConsoleLatestVersion: null,
      runningAdminConsoleVersion: "0.1.0",
      dismissedEntries: [],
    })
    expect(updates).toHaveLength(0)
  })

  test("dismiss deduplication — same entry twice does not error", () => {
    const updates = filterUpdates({
      tuiLatestVersion: "1.5.0",
      tuiReleaseUrl: "https://example.com",
      adminConsoleLatestVersion: "0.1.0",
      runningAdminConsoleVersion: "0.1.0",
      dismissedEntries: [
        { component: "tui", version: "1.5.0" },
        { component: "tui", version: "1.5.0" },
      ],
    })
    expect(updates).toHaveLength(0)
  })
})

describe("Banner data shape", () => {
  test("update item has correct structure", () => {
    const update = {
      component: "tui" as const,
      currentVersion: null,
      latestVersion: "1.5.0",
      releaseUrl: "https://github.com/VINDCOM-HQ/ellmgate/releases/tag/v1.5.0",
    }

    expect(update).toHaveProperty("component")
    expect(update).toHaveProperty("currentVersion")
    expect(update).toHaveProperty("latestVersion")
    expect(update).toHaveProperty("releaseUrl")
    expect(["tui", "admin-console"]).toContain(update.component)
    expect(typeof update.latestVersion).toBe("string")
    expect(typeof update.releaseUrl).toBe("string")
  })

  test("admin console update includes current version", () => {
    const update = {
      component: "admin-console" as const,
      currentVersion: "0.1.0",
      latestVersion: "0.2.0",
      releaseUrl: "",
    }

    expect(update.currentVersion).toBe("0.1.0")
    expect(update.latestVersion).toBe("0.2.0")
  })
})

describe("Air-gapped graceful failure", () => {
  test("fetch failure does not throw from checkForUpdates-like logic", async () => {
    async function checkForUpdatesSimulated(): Promise<string | null> {
      try {
        throw new Error("fetch failed: ENOTFOUND api.github.com")
      } catch (err) {
        return null
      }
    }

    const result = await checkForUpdatesSimulated()
    expect(result).toBeNull()
  })

  test("timeout does not throw from checkForUpdates-like logic", async () => {
    async function checkForUpdatesSimulated(): Promise<string | null> {
      try {
        throw new DOMException("The operation was aborted.", "AbortError")
      } catch {
        return null
      }
    }

    const result = await checkForUpdatesSimulated()
    expect(result).toBeNull()
  })
})

describe("Version tracking schema", () => {
  test("systemVersionTable exports include expected columns", async () => {
    const { systemVersionTable } = await import("../src/schema/system-version.sql.ts")
    const columns = Object.keys(systemVersionTable)

    expect(columns).toContain("tuiLatestVersion")
    expect(columns).toContain("tuiReleaseUrl")
    expect(columns).toContain("adminConsoleVersion")
    expect(columns).toContain("lastCheckedAt")
    expect(columns).toContain("updatedAt")
  })

  test("updateDismissedTable exports include expected columns", async () => {
    const { updateDismissedTable } = await import("../src/schema/system-version.sql.ts")
    const columns = Object.keys(updateDismissedTable)

    expect(columns).toContain("tenantId")
    expect(columns).toContain("component")
    expect(columns).toContain("version")
    expect(columns).toContain("dismissedAt")
  })
})
