import { test, expect } from "../../support/harness"
import { engineClient } from "../../support/engine"
import { seedUserMessage, withSession } from "../../support/sessions"
import { MODEL_SESSION_VIEW_ADDRESS, MODEL_SESSION_VIEW_PROMPT } from "../../support/model-session-view"

test("the model can request a preview without approving the address", async ({ page, inScratchProject }) => {
  await inScratchProject(async ({ root, openSession }) => {
    const client = engineClient(root)
    await withSession(client, "Model-requested preview", async ({ id }) => {
      await seedUserMessage(client, id, "Start preview from this chat")
      await openSession(id)
      const workspace = page.getByRole("group", { name: "Session workspace" })
      await workspace.getByRole("button", { name: "Browser", exact: true }).click()
      const address = page.getByRole("textbox", { name: "Website address" })
      await address.fill("http://127.0.0.1:9000/my-draft")
      await client.startTurn({
        sessionId: id,
        sendMessageRequest: { blocks: [{ type: "text", text: MODEL_SESSION_VIEW_PROMPT }] },
      })
      await expect(page.getByText(MODEL_SESSION_VIEW_ADDRESS, { exact: true })).toBeVisible({ timeout: 30_000 })
      await expect(address).toHaveValue("http://127.0.0.1:9000/my-draft")
      await page.getByRole("button", { name: "Use this address" }).click()
      await expect(address).toHaveValue(MODEL_SESSION_VIEW_ADDRESS)

      await openSession(id)
      await expect(page.getByRole("complementary", { name: "Browser", exact: true })).toHaveCount(0)
    })
  })
})
