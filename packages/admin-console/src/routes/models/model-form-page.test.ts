import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"
import { DEFAULT_FORM, SUPPORTED_PROVIDERS } from "./models-form-utils"

registerSvelteSsr()
const { default: ModelFormFields } = await import("./ModelFormFields.svelte")

function editor(editingId: string | null, licensed = true, modelType: ModelType = "llm") {
  return render(ModelFormFields, {
    props: {
      form: { ...DEFAULT_FORM, modelType, providerId: "openai", modelId: "fixture-chat", hasExistingKey: !!editingId },
      editingId,
      saving: false,
      formError: "",
      availableRoles: [{ id: "fixture-role", name: "Fixture role" }],
      visibleProviders: SUPPORTED_PROVIDERS,
      isLlmModelForm: true,
      canUseAdvancedModelConfig: licensed,
      cataloguePricing: { status: "idle" },
      handleOpenaiRegionChange: () => {},
      buildModelOptionsPreview: () => ({}),
      toggleModelRoleId: () => {},
      handleSave: async () => {},
    },
  }).body
}

describe("full-page model form", () => {
  it("renders named sections and page actions without a drawer", () => {
    const html = editor(null)
    expect(html).toContain('aria-label="Model configuration sections"')
    for (const label of ["Provider &amp; connection", "Capabilities", "Pricing", "Role access", "Model options", "Create Model"]) expect(html).toContain(label)
    expect(html).toContain('href="/models"')
    expect(html).not.toContain('role="dialog"')
  })

  it("keeps an existing credential masked and offers explicit replacement", () => {
    const html = editor("fixture-model")
    expect(html).toContain("A key is stored and hidden")
    expect(html).toContain("Replace key")
    expect(html).toContain("Update Model")
    expect(html).not.toContain('type="password"')
  })

  it("retains the Enterprise boundary and role selection", () => {
    const html = editor(null, false)
    expect(html).toContain("Enterprise")
    expect(html).toContain("Fixture role")
    expect(html).toContain("No roles selected - model available to ALL users.")
  })

  it("explains the chat and embeddings choice where the type is picked", () => {
    const html = editor(null)
    expect(html).toContain("Model type")
    expect(html).toContain('data-testid="model-type-llm"')
    expect(html).toContain('data-testid="model-type-embedding"')
    expect(html).toContain("Writes replies.")
    expect(html).toContain("It never chats.")
    expect(html).toContain("Most deployments do not need one.")
    expect(html).toContain("The type cannot be changed after saving.")
    expect(html.match(/type="radio" name="model-type"/g)?.length).toBe(2)
  })

  it("keeps the saved type fixed and explains it when editing an embeddings model", () => {
    const html = editor("fixture-model", true, "embedding")
    expect(html).toContain("Embeddings")
    expect(html).toContain('data-testid="model-type-summary"')
    expect(html).toContain("Agents and the WebUI never use it.")
    expect(html).not.toContain('name="model-type"')
  })
})
