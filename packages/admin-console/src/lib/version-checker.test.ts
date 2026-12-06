import { describe, expect, it } from "bun:test"

const { GITHUB_API_VERSION, MAX_RELEASE_BYTES, fetchLatestRelease, parseGitHubRelease } = await import(
  "./version-checker"
)

const REPO = "VINDCOM-HQ/ellmgate"
const RELEASE = {
  tag_name: "v1.4.2",
  html_url: "https://github.com/VINDCOM-HQ/ellmgate/releases/tag/v1.4.2",
  name: "Ellmgate 1.4.2",
}

describe("parseGitHubRelease", () => {
  it("reads the version and the release page", () => {
    expect(parseGitHubRelease(RELEASE, REPO)).toEqual({
      version: "1.4.2",
      releaseUrl: "https://github.com/VINDCOM-HQ/ellmgate/releases/tag/v1.4.2",
    })
  })

  it("refuses a release page that is not an https github.com page of the configured repository", () => {
    for (const html_url of [
      "javascript:alert(1)",
      "http://github.com/VINDCOM-HQ/ellmgate/releases/tag/v1.4.2",
      "https://github.com.evil.test/VINDCOM-HQ/ellmgate/releases/tag/v1.4.2",
      "https://evil.test/VINDCOM-HQ/ellmgate/releases/tag/v1.4.2",
      "https://github.com/someone-else/ellmgate/releases/tag/v1.4.2",
      "https://user:@github.com/VINDCOM-HQ/ellmgate/releases/tag/v1.4.2",
    ]) {
      expect(parseGitHubRelease({ ...RELEASE, html_url }, REPO)).toBeNull()
    }
  })

  it("refuses a malformed tag or body", () => {
    expect(parseGitHubRelease({ ...RELEASE, tag_name: "" }, REPO)).toBeNull()
    expect(parseGitHubRelease({ ...RELEASE, tag_name: "<script>" }, REPO)).toBeNull()
    expect(parseGitHubRelease({ ...RELEASE, tag_name: 3 }, REPO)).toBeNull()
    expect(parseGitHubRelease(null, REPO)).toBeNull()
    expect(parseGitHubRelease({ html_url: RELEASE.html_url }, REPO)).toBeNull()
  })
})

describe("fetchLatestRelease", () => {
  const calls: { url: string; headers: Headers }[] = []
  const answering = (response: () => Response): typeof fetch =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), headers: new Headers(init?.headers) })
      return response()
    }) as typeof fetch

  it("asks GitHub with a pinned API version, an identifying User-Agent and the optional token", async () => {
    calls.length = 0
    const release = await fetchLatestRelease({
      repo: REPO,
      token: "ghp_example",
      userAgent: "Ellmgate-Admin-Console/9.9.9",
      fetchFn: answering(() => Response.json(RELEASE)),
    })
    expect(release).toEqual({ version: "1.4.2", releaseUrl: RELEASE.html_url })
    expect(calls[0]?.url).toBe("https://api.github.com/repos/VINDCOM-HQ/ellmgate/releases/latest")
    expect(calls[0]?.headers.get("accept")).toBe("application/vnd.github+json")
    expect(calls[0]?.headers.get("x-github-api-version")).toBe(GITHUB_API_VERSION)
    expect(GITHUB_API_VERSION).toBe("2022-11-28")
    expect(calls[0]?.headers.get("user-agent")).toBe("Ellmgate-Admin-Console/9.9.9")
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer ghp_example")
  })

  it("sends no authorization without a token", async () => {
    calls.length = 0
    await fetchLatestRelease({
      repo: REPO,
      token: "",
      userAgent: "Ellmgate-Admin-Console/9.9.9",
      fetchFn: answering(() => Response.json(RELEASE)),
    })
    expect(calls[0]?.headers.has("authorization")).toBe(false)
  })

  it("refuses an oversized, failed or unreadable answer", async () => {
    const options = { repo: REPO, token: "", userAgent: "Ellmgate-Admin-Console/9.9.9" }
    const huge = JSON.stringify({ ...RELEASE, body: "x".repeat(MAX_RELEASE_BYTES) })
    expect(await fetchLatestRelease({ ...options, fetchFn: answering(() => new Response(huge)) })).toBeNull()
    expect(
      await fetchLatestRelease({ ...options, fetchFn: answering(() => new Response("{}", { status: 403 })) }),
    ).toBeNull()
    expect(await fetchLatestRelease({ ...options, fetchFn: answering(() => new Response("not json")) })).toBeNull()
  })

  it("refuses a repository name that is not owner/name", async () => {
    calls.length = 0
    const release = await fetchLatestRelease({
      repo: "../../orgs/x",
      token: "",
      userAgent: "Ellmgate-Admin-Console/9.9.9",
      fetchFn: answering(() => Response.json(RELEASE)),
    })
    expect(release).toBeNull()
    expect(calls).toEqual([])
  })
})
