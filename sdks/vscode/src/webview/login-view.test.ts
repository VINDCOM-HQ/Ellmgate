import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { ChatState } from "./store"

const posted: unknown[] = []
const EMAIL = "dev@example.test"
const TYPED = ["typed", "value"].join("-")

beforeAll(() => {
  GlobalRegistrator.register()
  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage: (message: unknown) => posted.push(message),
    getState: () => undefined,
    setState: () => undefined,
  }))
})

afterEach(async () => {
  const { render } = await import("preact")
  render(null, document.body)
  posted.splice(0)
})

afterAll(async () => {
  await GlobalRegistrator.unregister()
})

async function stateAfter(messages: readonly unknown[]): Promise<ChatState> {
  const { parseHostMessage } = await import("../panel/protocol")
  const { initialState, reduce } = await import("./store")
  return messages.reduce<ChatState>((state, raw) => {
    const message = parseHostMessage(raw)
    if (!message) throw new Error(`host message did not parse: ${JSON.stringify(raw)}`)
    return reduce(state, { kind: "host", message })
  }, initialState)
}

async function show(state: ChatState): Promise<HTMLElement> {
  const { h, render } = await import("preact")
  const { act } = await import("preact/test-utils")
  const { LoginView } = await import("./login-view")
  act(() => render(h(LoginView, { state }), document.body))
  return document.body
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  const { act } = await import("preact/test-utils")
  act(() => {
    input.value = value
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

async function submit(form: HTMLFormElement): Promise<void> {
  const { act } = await import("preact/test-utils")
  act(() => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
}

function inputs(root: HTMLElement): HTMLInputElement[] {
  return [...root.querySelectorAll("input")]
}

describe("the sign-in form", () => {
  it("asks for an email and password for Community local sign-in and sends them", async () => {
    const root = await show(await stateAfter([{ type: "sign_in.required", method: "password" }]))
    expect(root.querySelector("h1")?.textContent).toBe("Sign in to Ellmgate")
    expect(root.textContent).toContain("Use your Ellmgate account to continue.")
    const [email, password] = inputs(root)
    expect(email?.type).toBe("email")
    expect(password?.type).toBe("password")
    if (!email || !password) throw new Error("the credentials form has no inputs")
    await type(email, ` ${EMAIL} `)
    await type(password, TYPED)
    const form = root.querySelector("form")
    if (!form) throw new Error("no form")
    await submit(form)
    expect(posted).toEqual([{ type: "signIn.password", email: EMAIL, password: TYPED }])
  })

  it("offers browser sign-in for an organisation identity provider", async () => {
    const root = await show(await stateAfter([{ type: "sign_in.required", method: "browser" }]))
    expect(root.textContent).toContain("Use your organisation account to continue.")
    expect(inputs(root)).toHaveLength(0)
    const button = root.querySelector("button")
    expect(button?.textContent).toContain("Continue in browser")
    const { act } = await import("preact/test-utils")
    act(() => button?.dispatchEvent(new MouseEvent("click", { bubbles: true })))
    expect(posted).toEqual([{ type: "signIn" }])
  })

  it("shows the waiting label while the browser or device-code sign-in runs", async () => {
    const root = await show(
      await stateAfter([{ type: "sign_in.required", method: "browser" }, { type: "sign_in.started" }]),
    )
    const button = root.querySelector("button")
    expect(button?.textContent).toContain("Waiting for your browser…")
    expect(button?.disabled).toBe(true)
  })

  it("asks for a new password twice when the console requires a change", async () => {
    const root = await show(
      await stateAfter([
        { type: "sign_in.required", method: "password" },
        { type: "sign_in.step", step: "password_change", notice: { code: "password_change_required" } },
      ]),
    )
    expect(root.querySelector("h1")?.textContent).toBe("Choose a new password")
    expect(inputs(root).map((input) => input.type)).toEqual(["password", "password"])
  })
})

describe("the chat view while sign-in is waiting", () => {
  async function deliver(data: unknown): Promise<void> {
    const { act } = await import("preact/test-utils")
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data }))
    })
  }

  it("keeps the sign-in form when the engine reports ready after it", async () => {
    const { h, render } = await import("preact")
    const { act } = await import("preact/test-utils")
    const { App } = await import("./app")
    act(() => render(h(App, {}), document.body))
    expect(posted).toEqual([{ type: "webviewReady" }])
    await deliver({ type: "connection.status.changed", state: "starting" })
    await deliver({ type: "sign_in.required", method: "password" })
    await deliver({ type: "panel.initialised", mode: "community", licenseBlocked: false })
    await deliver({ type: "connection.status.changed", state: "ready" })
    expect(document.body.querySelector("[data-component='auth-card']")).not.toBeNull()
    expect(document.body.querySelector("input[type='password']")).not.toBeNull()
  })
})
