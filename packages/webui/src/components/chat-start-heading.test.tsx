import { afterAll, afterEach, beforeAll, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { createSignal } from "solid-js"

const register = !GlobalRegistrator.isRegistered
let heading: typeof import("@ellmgate-ai/ui/chat/start-heading")
let web: typeof import("solid-js/web")
let dispose: (() => void) | undefined

beforeAll(async () => {
  if (register) GlobalRegistrator.register({ url: "https://workspace.example.invalid/" })
  web = await import("solid-js/web")
  heading = await import("@ellmgate-ai/ui/chat/start-heading")
})

afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
})

afterAll(async () => {
  if (register) await GlobalRegistrator.unregister()
})

it("keeps the new-chat mark visible through custom-logo failures and theme changes", () => {
  const [light, changeTheme] = createSignal(true)
  const [logo, changeLogo] = createSignal("/fixture-brand.svg")
  dispose = web.render(
    () => (
      <heading.ChatStartHeading
        title="What are we working on?"
        mark={light() ? "/assets/branding/logo-dark.svg" : "/assets/branding/logo-mark-eg.svg"}
        logo={logo()}
      />
    ),
    document.body,
  )

  const image = document.querySelector("img")!
  expect(document.querySelector("h1")?.textContent).toBe("What are we working on?")
  expect(image.getAttribute("alt")).toBe("")
  expect(image.getAttribute("src")).toBe("/fixture-brand.svg")
  image.dispatchEvent(new Event("error"))
  expect(image.getAttribute("src")).toBe("/assets/branding/logo-dark.svg")
  changeTheme(false)
  expect(image.getAttribute("src")).toBe("/assets/branding/logo-mark-eg.svg")
  changeLogo("/replacement-brand.svg")
  expect(image.getAttribute("src")).toBe("/replacement-brand.svg")
})
