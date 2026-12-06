import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { render } from "svelte/server"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import { ENTERPRISE_EDITION_MESSAGE } from "#lib/enterprise-ui/edition-copy.ts"

registerSvelteSsr()

const { default: EnterpriseViewHost } = await import("./EnterpriseViewHost.svelte")
const { default: EnterpriseRequired } = await import("./EnterpriseRequired.svelte")
const { default: Fixture } = await import("../../../test-support/EnterpriseViewFixture.svelte")

const LICENCE_MESSAGE = featureAccessMessage("needs_enterprise") ?? ""

function decode(html: string): string {
  return html.replaceAll("&amp;", "&").replaceAll("&#39;", "'").replaceAll("&quot;", '"')
}

describe("EnterpriseViewHost", () => {
  it("renders the Enterprise view with its props when the view is installed", () => {
    const { body } = render(EnterpriseViewHost, {
      props: { view: Fixture, props: { title: "Policy overview" }, featureLabel: "Policy studio" },
    })
    expect(body).toContain('data-testid="fixture-view"')
    expect(body).toContain("Policy overview")
    expect(body).not.toContain('data-testid="enterprise-required"')
  })

  it("renders the Enterprise edition card when the view is absent", () => {
    const { body } = render(EnterpriseViewHost, {
      props: { view: null, props: { title: "unused" }, featureLabel: "Policy studio" },
    })
    expect(body).toContain('data-variant="edition"')
    expect(decode(body)).toContain(ENTERPRISE_EDITION_MESSAGE)
    expect(body).toContain("Policy studio")
    expect(body).not.toContain('data-testid="fixture-view"')
  })

  it("renders the licence card when the view is absent and the licence does not cover the feature", () => {
    const { body } = render(EnterpriseViewHost, {
      props: { view: null, props: { title: "unused" }, featureLabel: "Shadow AI", access: "needs_enterprise" },
    })
    expect(body).toContain('data-variant="licence"')
    expect(decode(body)).toContain(LICENCE_MESSAGE)
  })
})

describe("EnterpriseRequired", () => {
  it("renders the edition variant with the Enterprise edition text and no path", () => {
    const { body } = render(EnterpriseRequired, { props: { variant: "edition", featureLabel: "Evaluations" } })
    expect(decode(body)).toContain(ENTERPRISE_EDITION_MESSAGE)
    expect(body).toContain("Evaluations")
    expect(body).not.toMatch(/node_modules|[\/]src[\/]|ee[\/]/)
  })

  it("renders the licence variant through the licence gate wording", () => {
    const { body } = render(EnterpriseRequired, {
      props: { variant: "licence", featureLabel: "Audit trail", access: "unavailable" },
    })
    expect(decode(body)).toContain(featureAccessMessage("unavailable") ?? "")
    expect(body).toContain("Activate your license on the License page to unlock this feature.")
  })

  it("treats a licence variant without a locked access state as needing Enterprise", () => {
    const { body } = render(EnterpriseRequired, {
      props: { variant: "licence", featureLabel: "Audit trail", access: "available" },
    })
    expect(decode(body)).toContain(LICENCE_MESSAGE)
  })

  it("uses semantic design tokens rather than raw colours", () => {
    for (const name of ["EnterpriseRequired.svelte", "EnterpriseViewHost.svelte"]) {
      const source = readFileSync(join(import.meta.dir, name), "utf8")
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(source).not.toMatch(/\b(?:text|bg|border)-(?:red|gray|slate|zinc|amber|green|blue)-\d{2,3}\b/)
    }
  })
})
