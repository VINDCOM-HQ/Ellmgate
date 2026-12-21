import { test, expect } from "../../support/harness"
import { engineClient } from "../../support/engine"
import { seedUserMessage, withSession } from "../../support/sessions"
import { composer, composerForm, sendButton } from "../../pages/composer"
import { offeredProviderList, offerTestModels } from "../../support/offered-models"
import { BROWSER_CONTEXT_PNG, BROWSER_CONTEXT_REPLY, BROWSER_CONTEXT_TEXT, TERMINAL_COMMAND_PROMPT, TERMINAL_COMMAND_SCRIPT } from "../../support/model-session-view"
type ProjectPreviewBounds = { x: number; y: number; width: number; height: number }
type TestCommand = { language: string; text: string }
type ProjectTerminalEvent = { type: "data"; bytes: number[] } | { type: "exit"; code: number }
type WorkspaceTestHost = {
  projectPreview: {
    open(url: string, owner: string, bounds: ProjectPreviewBounds): Promise<"native" | "chromium" | void>
    resize(owner: string, bounds: ProjectPreviewBounds): Promise<void>
    close(owner: string): Promise<void>
    chromium?: {
      frame(owner: string, since: number): Promise<{ sequence: number; image: string } | null>
      input(owner: string, event: Record<string, unknown>): Promise<void>
      devTools(owner: string): Promise<void>
    }
    capture?(owner: string): Promise<string>
    inspect?(owner: string): Promise<{
      origin: string
      title: string
      readyState: string
      status: number
      elapsedMs: number
      resourceCount: number
      failedResources: number
      text: string
    }>
  }
  projectTerminal?: {
    open(directory: string, emit: (event: ProjectTerminalEvent) => void, command?: TestCommand): Promise<string>
    close(id: string): Promise<void>
    write(id: string, text: string): Promise<void>
    resize(id: string, rows: number, cols: number): Promise<void>
  }
}

type Probes = {
  scopes: string[]
  closed: string[]
  keystrokes: string[]
  sizes: Array<[number, number]>
  opened: Array<{ url: string; bounds: ProjectPreviewBounds }>
  previewSizes: ProjectPreviewBounds[]
}

type Harness = Window & {
  ellmgateSettingsTest?: WorkspaceTestHost
  workspaceProbes?: Probes
  terminalRuns?: Array<{ directory: string; command: TestCommand }>
  finishCommand?: (event: ProjectTerminalEvent) => void
}

test("workspace tools render an embedded preview and retain an interactive shell while switching", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1360, height: 880 })
  await page.addInitScript(() => {
    const scope = window as Harness
    const probes: Probes = { scopes: [], closed: [], keystrokes: [], sizes: [], opened: [], previewSizes: [] }
    scope.workspaceProbes = probes
    scope.ellmgateSettingsTest = {
      projectPreview: {
        async open(url, _owner, bounds) { probes.opened.push({ url, bounds }) },
        async resize(_owner, bounds) { probes.previewSizes.push(bounds) },
        async close() {},
      },
      projectTerminal: {
        async open(directory, emit) {
          probes.scopes.push(directory)
          if (probes.scopes.length > 1) {
            emit({ type: "data", bytes: Array.from(new TextEncoder().encode("shell startup failed")) })
            emit({ type: "exit", code: 1 })
            return "short-lived-shell"
          }
          emit({ type: "data", bytes: Array.from(new TextEncoder().encode("\x1b[6n\x1b[32mproject-shell\x1b[0m $ ")) })
          return "test-shell"
        },
        async close(id) { probes.closed.push(id) },
        async write(_id, text) { probes.keystrokes.push(text) },
        async resize(_id, rows, cols) { probes.sizes.push([rows, cols]) },
      },
    }
  })
  await inScratchProject(async ({ root, openSession }) => {
    const client = engineClient(root)
    await withSession(client, "Workspace panes", async ({ id }) => {
      await seedUserMessage(client, id, "Keep this conversation visible")
      await openSession(id)
      const workspace = page.getByRole("group", { name: "Session workspace" })
      const read = () => page.evaluate(() => (window as Harness).workspaceProbes!)
      await expect(workspace.getByRole("button", { name: "Text", exact: true })).toHaveCount(0)
      await expect(workspace.getByRole("button", { name: "Changes", exact: true })).toHaveCount(0)

      await workspace.getByRole("button", { name: "Browser", exact: true }).click()
      const browser = page.getByRole("complementary", { name: "Browser", exact: true })
      const address = browser.getByRole("textbox", { name: "Website address" })
      await address.fill("http://127.0.0.1:4321")
      expect((await read()).opened).toHaveLength(0)
      await browser.getByRole("button", { name: "Open", exact: true }).click()
      await expect.poll(async () => (await read()).opened).toMatchObject([
        { url: "http://127.0.0.1:4321/", bounds: { width: expect.any(Number), height: expect.any(Number) } },
      ])
      const opened = (await read()).opened[0]!
      expect(opened.bounds.width).toBeGreaterThan(250)
      expect(opened.bounds.height).toBeGreaterThan(200)

      await workspace.getByRole("button", { name: "Terminal", exact: true }).click()
      await expect.poll(async () => (await read()).previewSizes.at(-1)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
      const terminal = page.getByRole("complementary", { name: "Terminal", exact: true })
      await terminal.getByRole("button", { name: "Start terminal" }).click()
      await expect.poll(async () => (await read()).scopes).toEqual([expect.any(String)])
      await expect(terminal.locator(".xterm-rows")).toContainText("project-shell")
      await expect(terminal.locator(".xterm-helper-textarea")).toBeFocused()
      await expect.poll(async () => (await read()).keystrokes.join("")).toBe("\x1b[1;1R")
      await page.keyboard.type("echo local-shell")
      await page.keyboard.press("Enter")
      await expect.poll(async () => (await read()).keystrokes.join("")).toBe("\x1b[1;1Recho local-shell\r")
      await expect.poll(async () => (await read()).sizes.length).toBeGreaterThan(0)

      await workspace.getByRole("button", { name: "Browser", exact: true }).click()
      await expect(address).toHaveValue("http://127.0.0.1:4321/")
      await expect.poll(async () => (await read()).previewSizes.at(-1)?.width).toBeGreaterThan(250)
      await workspace.getByRole("button", { name: "Terminal", exact: true }).click()
      await expect(terminal.locator(".xterm-rows")).toContainText("project-shell")
      expect((await read()).scopes).toHaveLength(1)
      expect((await read()).closed).toEqual([])
      await expect(page.getByText("Keep this conversation visible")).toBeVisible()

      await page.setViewportSize({ width: 700, height: 780 })
      await expect(terminal).toBeVisible()
      await terminal.getByRole("button", { name: "End terminal" }).click()
      await expect.poll(async () => (await read()).closed).toEqual(["test-shell"])
      await terminal.getByRole("button", { name: "Start terminal" }).click()
      await expect(terminal.locator(".xterm-rows")).toContainText("shell startup failed")
      await expect.poll(async () => (await read()).closed).toEqual(["test-shell", "short-lived-shell"])
      await terminal.getByRole("button", { name: "Close", exact: true }).press("Escape")
      await expect(terminal).not.toBeVisible()
      await expect(workspace.getByRole("button", { name: "Terminal", exact: true })).toBeFocused()
    })
  })
})

test("Run in Terminal opens the command output and keeps the project shell", async ({ page, inScratchProject }) => {
  await offerTestModels(page)
  await page.addInitScript(() => {
    const scope = window as Harness
    scope.terminalRuns = []
    scope.ellmgateSettingsTest = {
      projectPreview: { async open() {}, async close() {}, async resize() {} },
      projectTerminal: {
        async open(directory, emit, command) {
          if (!command) {
            emit({ type: "data", bytes: Array.from(new TextEncoder().encode("Existing shell")) })
            return "manual-shell"
          }
          scope.terminalRuns!.push({ directory, command })
          scope.finishCommand = emit
          emit({ type: "data", bytes: Array.from(new TextEncoder().encode("Suggested command output")) })
          return "command-shell"
        },
        async close() {},
        async resize() {},
        async write() { throw new Error("The suggested command must use its own terminal") },
      },
    }
  })

  await inScratchProject(async ({ root, openSession }) => {
    await withSession(engineClient(root), "Run a suggested command", async ({ id }) => {
      await openSession(id)
      await composer(page).fill(TERMINAL_COMMAND_PROMPT)
      await sendButton(page).click()
      const runs = () => page.evaluate(() => (window as Harness).terminalRuns ?? [])
      const run = page.getByRole("button", { name: "Run in Terminal", exact: true })
      await expect(run).toHaveCount(1)
      await expect(run).toBeVisible()
      expect(await runs()).toEqual([])
      await page.getByRole("button", { name: "Terminal", exact: true }).click()
      const terminal = page.getByRole("complementary", { name: "Terminal", exact: true })
      await terminal.getByRole("button", { name: "Start terminal" }).click()
      await expect(terminal.locator(".xterm-rows").filter({ visible: true })).toContainText("Existing shell")
      await run.press("Enter")
      await expect(terminal.locator(".xterm-rows").filter({ visible: true })).toContainText("Suggested command output")
      const [first] = await runs()
      expect(first?.directory.replaceAll("\\", "/").toLowerCase()).toBe(root.replaceAll("\\", "/").toLowerCase())
      expect(first?.command.language).toBe("powershell")
      expect(first?.command.text.trimEnd()).toBe(TERMINAL_COMMAND_SCRIPT)
      await run.click()
      expect(await runs()).toHaveLength(1)
      await page.evaluate(() => (window as Harness).finishCommand?.({ type: "exit", code: 7 }))
      await expect(terminal.getByText("Command exited with code 7")).toBeVisible()
      await terminal.getByRole("button", { name: "Project shell", exact: true }).click()
      await expect(terminal.locator(".xterm-rows").filter({ visible: true })).toContainText("Existing shell")
      await run.click()
      await expect.poll(runs).toHaveLength(2)
    })
  })
})

test("the session browser adds a public page screenshot and diagnostics to the model input", async ({ page, inScratchProject }) => {
  const catalogue = offeredProviderList()
  for (const model of catalogue.data[0]!.models) {
    model.capabilities = { ...model.capabilities, attachments: true, input: { ...model.capabilities.input, image: true } }
  }
  await offerTestModels(page, catalogue)
  const png = "data:image/png;base64," + BROWSER_CONTEXT_PNG
  await page.addInitScript(({ png, text }) => {
    const scope = window as Harness
    scope.workspaceProbes = { scopes: [], closed: [], keystrokes: [], sizes: [], opened: [], previewSizes: [] }
    scope.ellmgateSettingsTest = {
      projectPreview: {
        async open(url, _owner, bounds) { scope.workspaceProbes!.opened.push({ url, bounds }) },
        async resize() {},
        async close() {},
        async capture() { return png },
        async inspect() {
          return {
            origin: "https://example.com",
            title: "Example Domain",
            readyState: "complete",
            status: 200,
            elapsedMs: 32,
            resourceCount: 2,
            failedResources: 1,
            text,
          }
        },
      },
    }
  }, { png, text: BROWSER_CONTEXT_TEXT })
  await inScratchProject(async ({ root, openSession }) => {
    const client = engineClient(root)
    await withSession(client, "Browser context", async ({ id }) => {
      await seedUserMessage(client, id, "Review a website in this chat")
      await openSession(id)
      await page.getByRole("group", { name: "Session workspace" }).getByRole("button", { name: "Browser", exact: true }).click()
      const browser = page.getByRole("complementary", { name: "Browser", exact: true })
      await browser.getByRole("textbox", { name: "Website address" }).fill("example.com")
      await browser.getByRole("button", { name: "Open", exact: true }).click()
      await expect.poll(() => page.evaluate(() => (window as Harness).workspaceProbes?.opened[0]?.url))
        .toBe("https://example.com/")

      await browser.getByRole("button", { name: "Attach screenshot" }).click()
      await expect(composerForm(page).getByRole("button", { name: "Remove this attachment" })).toBeVisible()
      await browser.getByRole("button", { name: "Add page details" }).click()
      await expect(composer(page)).toContainText("HTTP errors observed 1")

      await sendButton(page).click()
      await expect(page.getByRole("paragraph").filter({ hasText: BROWSER_CONTEXT_REPLY })).toBeVisible({ timeout: 20_000 })
    })
  })
})

test("the Chromium pane renders frames, forwards input, and opens its own developer tools", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1360, height: 880 })
  await page.addInitScript(({ image }) => {
    const scope = window as Harness
    const probes = { owner: "", inputs: [] as Array<Record<string, unknown>>, inspectors: [] as string[], reads: 0 }
    ;(window as Window & { chromiumProbes?: typeof probes }).chromiumProbes = probes
    scope.ellmgateSettingsTest = {
      projectPreview: {
        async open(_url, owner) {
          probes.owner = owner
          return "chromium"
        },
        async resize() {},
        async close() {},
        chromium: {
          async frame(_owner, since) {
            probes.reads += 1
            return since === 0 ? { sequence: 1, image } : null
          },
          async input(owner, event) { probes.inputs.push({ owner, ...event }) },
          async devTools(owner) { probes.inspectors.push(owner) },
        },
      },
    }
  }, { image: "data:image/png;base64," + BROWSER_CONTEXT_PNG })

  await inScratchProject(async ({ root, openSession }) => {
    await withSession(engineClient(root), "Chromium preview", async ({ id }) => {
      await seedUserMessage(engineClient(root), id, "Use the in-app browser")
      await openSession(id)
      const probes = () => page.evaluate(() => {
        const test = window as Window & {
          chromiumProbes?: {
            owner: string
            inputs: Array<Record<string, unknown>>
            inspectors: string[]
            reads: number
          }
        }
        return test.chromiumProbes!
      })
      const toggle = page.getByRole("group", { name: "Session workspace" }).getByRole("button", { name: "Browser", exact: true })
      await toggle.click()
      const browser = page.getByRole("complementary", { name: "Browser", exact: true })
      await browser.getByRole("textbox", { name: "Website address" }).fill("http://127.0.0.1:4321")
      await browser.getByRole("button", { name: "Open", exact: true }).click()
      const viewport = browser.locator('[data-slot="chromium-viewport"]')
      await expect(viewport.locator("img")).toBeVisible()
      await viewport.click({ position: { x: 30, y: 35 } })
      await page.keyboard.insertText("Ellmgate ✓")
      await viewport.getByRole("textbox", { name: "Browser viewport" }).evaluate((input) => {
        const clipboard = new DataTransfer()
        clipboard.setData("text/plain", "Pasted into Chromium ✓")
        input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }))
      })
      const owner = (await probes()).owner
      await expect.poll(async () => (await probes()).inputs).toEqual(expect.arrayContaining([
        expect.objectContaining({ owner, kind: "button", down: true }),
        expect.objectContaining({ owner, kind: "text", text: "Ellmgate ✓" }),
        expect.objectContaining({ owner, kind: "text", text: "Pasted into Chromium ✓" }),
      ]))
      await browser.getByRole("button", { name: "DevTools", exact: true }).click()
      await expect.poll(async () => (await probes()).inspectors).toEqual([owner])

      await toggle.click()
      await expect(browser).toBeHidden()
      await expect(viewport.locator("img")).toHaveCount(0)
      await toggle.click()
      await expect(viewport.locator("img")).toBeVisible()
    })
  })
})
