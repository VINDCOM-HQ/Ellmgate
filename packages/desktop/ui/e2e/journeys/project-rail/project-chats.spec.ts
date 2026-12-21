import { basename, normalize } from "node:path"
import { test, expect } from "../../support/harness"
import { openCommandPalette, searchBox } from "../../pages/dialogs"
import { submitComposer } from "../../pages/composer"
import { showProjectList } from "../../pages/projects"
import { engineClient } from "../../support/engine"
import { directoryFromSlug, projectSlugFromUrl, sessionIdFromUrl } from "../../support/routes"
import { cleanupTestProject, createTestProject } from "../../support/scratch-projects"
import { deleteSession, seedUserMessage, sessionSnapshot, withSession } from "../../support/sessions"
import { en } from "../../support/ui-strings"

test("searches chats from the top bar and restores the original chat after reload", async ({
  page,
  inScratchProject,
}) => {
  await page.setViewportSize({ width: 1400, height: 880 })
  const other = await createTestProject()

  try {
    const otherClient = engineClient(other)
    await withSession(otherClient, "Other project chat", async (otherChat) => {
      await seedUserMessage(otherClient, otherChat.id, "The restricted [forecast] belongs to the other project.")
      await inScratchProject(
        async ({ root, openSession }) => {
          const client = engineClient(root)
          const readRoute = () => {
            const url = page.url()
            const slug = projectSlugFromUrl(url)
            return { directory: slug ? normalize(directoryFromSlug(slug)) : undefined, id: sessionIdFromUrl(url) }
          }
          await withSession(client, "Quarterly planning", async (chat) => {
            const message = "Keep the approved [forecast] numbers from the original brief."
            await seedUserMessage(client, chat.id, message)
            const prompt = (await client.listMessages({ sessionId: chat.id })).data?.data.find(
              (item) => item.role === "user",
            )
            const block = prompt?.blocks?.find((item) => item.type === "text" && item.text === message)
            if (!prompt || !block) throw new Error("Missing seeded message and text block")
            await showProjectList(page)
            const navigation = page.getByRole("navigation", { name: en["nav.label"], exact: true })
            const section = page.getByRole("region", { name: basename(root), exact: true })
            const open = section.getByRole("button", { name: "Open", exact: true })
            const archived = section.getByRole("button", { name: "Archived", exact: true })
            const link = section.getByRole("link", { name: chat.title, exact: true })
            const row = section.getByRole("listitem").filter({
              has: page.getByRole("link", { name: chat.title, exact: true }),
            })

            await expect(link).toBeVisible()
            await expect(section.getByRole("link", { name: "Other project chat" })).toHaveCount(0)
            await expect(navigation.getByRole("searchbox")).toHaveCount(0)
            await expect(navigation.getByPlaceholder("Filter chats…")).toHaveCount(0)

            const search = page.getByRole("button", { name: /^Search in / })
            await expect(search).toHaveCount(1)
            await search.click()
            const palette = page.getByRole("dialog")
            const text = searchBox(palette)
            await text.fill("unrelated")
            await expect(palette.getByText(en["finder.nothing"])).toBeVisible()
            await text.fill("quarterly")
            await expect(palette.getByRole("button", { name: /Quarterly planning/ })).toBeVisible()
            await text.fill("[FORECAST]")
            const result = palette.getByRole("button", { name: /Quarterly planning/ })
            await expect(result).toContainText(message)
            await expect(palette.getByText("Other project chat")).toHaveCount(0)
            await result.click()
            await expect.poll(() => new URL(page.url()).hash).toBe("#message-" + prompt.id + "/block-" + block.id)
            const promptText = page.getByRole("main").locator('[data-chat-block="' + block.id + '"]')
            await expect(promptText).toBeInViewport()
            await expect(promptText).toContainText(message)

            await row.getByRole("button", { name: "Archive", exact: true }).click()
            await expect.poll(async () => (await sessionSnapshot(client, chat.id))?.archivedAt).toBeDefined()
            await expect(link).toHaveCount(0)

            await openSession()
            await showProjectList(page)
            await archived.click()
            const archivedSearch = await openCommandPalette(page)
            await searchBox(archivedSearch).fill("[forecast]")
            const archivedResult = archivedSearch.getByRole("button", { name: /Quarterly planning/ })
            await expect(archivedResult).toContainText("Archived")
            await expect(archivedResult).toContainText(message)
            await archivedResult.click()
            await expect(promptText).toBeInViewport()
            await row.getByRole("button", { name: "Restore", exact: true }).click()
            await expect.poll(async () => (await sessionSnapshot(client, chat.id))?.archivedAt).toBeUndefined()
            await expect(link).toHaveCount(0)

            await open.click()
            await link.click()
            await expect.poll(readRoute).toEqual({ directory: normalize(root), id: chat.id })
            expect((await sessionSnapshot(client, chat.id))?.title).toBe(chat.title)
            await expect(promptText).toContainText(message)

            const newChat = page.getByRole("button", { name: "New chat", exact: true })
            await expect(newChat).toHaveCount(1)
            await expect(page.getByRole("button", { name: "Open a project", exact: true })).toBeVisible()
            await newChat.click()
            await expect.poll(readRoute).toEqual({ directory: normalize(root), id: undefined })

            await navigation
              .getByRole("button")
              .filter({ hasText: basename(other) })
              .click({ timeout: 10000 })
            const otherSection = page.getByRole("region", { name: basename(other), exact: true })
            await expect(otherSection.getByRole("link", { name: "Other project chat" })).toBeVisible()
            await expect(otherSection.getByRole("link", { name: chat.title, exact: true })).toHaveCount(0)

            await page.setViewportSize({ width: 1024, height: 800 })
            await page.getByRole("button", { name: "Menu", exact: true }).click()
            await navigation
              .getByRole("button")
              .filter({ hasText: basename(root) })
              .click({ timeout: 10000 })
            await expect(link).toBeVisible()
            await archived.focus()
            await archived.press("Enter")
            await expect(section.getByText("No archived chats")).toBeVisible()
          })
        },
        { extra: [other] },
      )
    })
  } finally {
    await cleanupTestProject(other)
  }
})

test("starts a new chat directly in a different project", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 880 })
  const other = await createTestProject()
  const client = engineClient(other)
  const firstMessage = "This new chat belongs to the second project."
  let created: string | undefined

  try {
    await withSession(client, "Existing project chat", async (previous) => {
      await inScratchProject(async () => {
        await showProjectList(page)
        const nav = page.getByRole("navigation", { name: en["nav.label"], exact: true })
        const project = page.getByRole("region", { name: basename(other), exact: true })
        const directory = () => {
          const slug = projectSlugFromUrl(page.url())
          return slug ? normalize(directoryFromSlug(slug)) : undefined
        }
        await expect(project).toBeHidden()
        const start = nav.getByRole("button", { name: "New chat in " + basename(other), exact: true })
        await expect(start).toBeVisible()
        await start.focus()
        await start.press("Enter")

        await expect.poll(directory).toBe(normalize(other))
        await expect.poll(() => sessionIdFromUrl(page.url())).toBeUndefined()
        await expect(project.getByRole("link", { name: previous.title, exact: true })).toBeVisible()

        await submitComposer(page, firstMessage)
        await expect.poll(() => (created = sessionIdFromUrl(page.url()))).toBeTruthy()
        expect(created).not.toBe(previous.id)
        await expect.poll(async () => {
          const session = await sessionSnapshot(client, created!)
          return session ? normalize(session.workspacePath) : undefined
        }).toBe(normalize(other))
        await expect.poll(async () => {
          const messages = (await client.listMessages({ sessionId: created! })).data?.data ?? []
          return messages.some((message) => message.role === "assistant" && message.blocks?.some(
            (block) => block.type === "text" && block.text === "Scripted e2e reply.",
          ))
        }, { timeout: 25_000 }).toBe(true)
      }, { extra: [other] })
    })
  } finally {
    if (created) await deleteSession(client, created)
    await cleanupTestProject(other)
  }
})

test("opens an assistant search hit at its exact text block in the current chat", async ({
  page,
  inScratchProject,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1400, height: 720 })

  await inScratchProject(async ({ root, openSession }) => {
    const client = engineClient(root)
    await withSession(client, "Meeting follow-up", async (chat) => {
      await openSession(chat.id)
      await submitComposer(page, "Please acknowledge this note.")
      const assistantBody = "Scripted e2e reply."
      await expect
        .poll(
          async () => {
            const messages = (await client.listMessages({ sessionId: chat.id })).data?.data ?? []
            return messages
              .find((message) => message.role === "assistant")
              ?.blocks?.some((block) => block.type === "text" && block.text === assistantBody)
          },
          { timeout: 90_000 },
        )
        .toBe(true)

      const messages = (await client.listMessages({ sessionId: chat.id })).data?.data ?? []
      const reply = messages.find((message) => message.role === "assistant")
      const block = reply?.blocks?.find((item) => item.type === "text" && item.text === assistantBody)
      if (!reply || !block) throw new Error("Missing assistant text block")

      for (let index = 0; index < 8; index++) {
        await seedUserMessage(client, chat.id, "Agenda item " + index)
        await expect
          .poll(async () => (await client.listMessages({ sessionId: chat.id })).data?.data.length)
          .toBeGreaterThan(messages.length + index)
      }
      await openSession(chat.id)
      const answer = page.getByRole("main").locator('[data-chat-block="' + block.id + '"]')
      await expect(answer).toBeVisible()
      await expect(answer).not.toBeInViewport()

      const palette = await openCommandPalette(page)
      await searchBox(palette).fill(assistantBody)
      const result = palette.getByRole("button", { name: /Meeting follow-up/ })
      await expect(result).toContainText(assistantBody)
      await result.click()
      await expect.poll(() => new URL(page.url()).hash).toBe("#message-" + reply.id + "/block-" + block.id)
      await expect(answer).toBeInViewport()

      await page.getByRole("log").evaluate((log) => {
        const viewport = log.parentElement
        viewport?.scrollTo({ top: viewport.scrollHeight, behavior: "instant" })
      })
      await expect(answer).not.toBeInViewport()
      await expect(palette).toHaveCount(0)
      const reopened = await openCommandPalette(page)
      await searchBox(reopened).fill(assistantBody)
      await reopened.getByRole("button", { name: /Meeting follow-up/ }).click()
      await expect(answer).toBeInViewport()
    })
  })
})
