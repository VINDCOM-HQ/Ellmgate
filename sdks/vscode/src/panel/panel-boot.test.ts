import { beforeAll, describe, expect, it, mock } from "bun:test"
import type * as vscode from "vscode"
import type { SignInSettings } from "@vindcom/platform-core/auth/sign-in-settings"
import { TestIsolation } from "@vindcom/platform-core/security/test-isolation"
import type { PanelController } from "./panel-controller"
import type { Boot } from "./boot"

type Listener<T> = (value: T) => unknown

class FunctionalEventEmitter<T> {
  private readonly listeners = new Set<Listener<T>>()
  readonly event = (listener: Listener<T>) => {
    this.listeners.add(listener)
    return { dispose: () => this.listeners.delete(listener) }
  }
  fire(value: T): void {
    this.listeners.forEach((listener) => listener(value))
  }
  dispose(): void {
    this.listeners.clear()
  }
}

type StatusItem = {
  text: string
  tooltip: unknown
  command: unknown
  name: string
  visible: boolean
  show(): void
  hide(): void
  dispose(): void
}

const host = {
  opened: [] as string[],
  progress: [] as string[],
  executed: [] as string[],
  information: [] as string[],
  statusItems: [] as StatusItem[],
}

const disposable = () => ({ dispose: () => undefined })

function statusItem(): StatusItem {
  const item: StatusItem = {
    text: "",
    tooltip: undefined,
    command: undefined,
    name: "",
    visible: false,
    show: () => {
      item.visible = true
    },
    hide: () => {
      item.visible = false
    },
    dispose: () => undefined,
  }
  host.statusItems.push(item)
  return item
}

class StubTreeItem {
  constructor(
    public label: string,
    public collapsibleState: number,
  ) {}
}

const uri = (path: string) => ({ fsPath: path, path, toString: () => path })

mock.module("vscode", () => ({
  EventEmitter: FunctionalEventEmitter,
  TreeItem: StubTreeItem,
  ThemeIcon: class {
    constructor(public id: string) {}
  },
  ThemeColor: class {
    constructor(public id: string) {}
  },
  MarkdownString: class {
    value = ""
    appendMarkdown(text: string) {
      this.value += text
      return this
    }
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ViewColumn: { Active: -1, Beside: -2 },
  ProgressLocation: { Notification: 15 },
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
  FileType: { File: 1, Directory: 2 },
  Uri: {
    file: uri,
    parse: uri,
    joinPath: (base: { path: string }, ...parts: string[]) => uri([base.path, ...parts].join("/")),
  },
  env: {
    sessionId: "test-session",
    openExternal: async (target: unknown) => {
      host.opened.push(String(target))
      return true
    },
    asExternalUri: async (value: unknown) => value,
  },
  authentication: { registerAuthenticationProvider: disposable },
  workspace: {
    registerTextDocumentContentProvider: disposable,
    onDidCloseTextDocument: disposable,
    getConfiguration: () => ({ get: () => undefined, inspect: () => undefined }),
    workspaceFolders: undefined,
    fs: { stat: async () => ({ type: 1 }), createDirectory: async () => undefined },
  },
  commands: {
    registerCommand: disposable,
    executeCommand: async (command: string) => {
      host.executed.push(command)
      return undefined
    },
  },
  window: {
    activeTextEditor: undefined,
    createStatusBarItem: statusItem,
    createTreeView: () => ({ onDidChangeVisibility: disposable, dispose: () => undefined }),
    registerWebviewViewProvider: disposable,
    showInformationMessage: async (message: string) => {
      host.information.push(message)
      return undefined
    },
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
    withProgress: async (options: { title?: string }) => {
      host.progress.push(options.title ?? "")
      return undefined
    },
  },
}))

const LOCAL_SETTINGS: SignInSettings.Document = {
  consoleUrl: "https://localhost:5000",
  edition: "community",
  provider: "local",
  issuer: "https://localhost:5000",
  clientIds: { desktop: "ellmgate-desktop", tui: "ellmgate-tui", vscode: "ellmgate-vscode" },
  scopes: ["openid", "profile", "email", "groups", "offline_access"],
  apiAudience: "ellmgate-gateway",
  tokenExchange: null,
}

function extensionContext(): vscode.ExtensionContext {
  const stored = new Map<string, unknown>()
  const context = {
    subscriptions: [] as { dispose(): unknown }[],
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
    globalState: {
      get: (key: string) => stored.get(key),
      update: async (key: string, value: unknown) => {
        stored.set(key, value)
      },
    },
  }
  return context as unknown as vscode.ExtensionContext
}

type Booted = { readonly panel: PanelController; readonly boot: Boot }

async function bootToSignIn(): Promise<Booted> {
  const gate = await import("../enterprise/gate")
  const { PanelController: Controller } = await import("./panel-controller")
  const { createBoot } = await import("./boot")
  const panel = new Controller(uri("D:/extension") as unknown as vscode.Uri, null, "development")
  panel.register()
  const settled: string[] = []
  const boot = createBoot({
    context: extensionContext(),
    build: "development",
    panel: {
      beginBoot: () => panel.beginBoot(),
      engineSignInSettings: async () => ({ ok: true, value: LOCAL_SETTINGS }),
      setEnterprise: (state) => panel.setEnterprise(state),
      settleStartupProblem: (failure) => panel.settleStartupProblem(failure),
      failActivation: () => panel.failActivation(),
      markGateSettled: () => panel.markGateSettled(),
      reinitialiseWebviews: () => panel.reinitialiseWebviews(),
    },
    initialize: gate.initialize,
    adopt: () => settled.push("adopt"),
    settled: async () => {
      settled.push("settled")
    },
  })
  await boot.start()
  expect(gate.signInRequired()).toEqual({ method: "password" })
  return { panel, boot }
}

const FOCUS = "ellmgate.chatView.focus"
beforeAll(() => {
  expect(TestIsolation.isTestRuntime()).toBe(true)
})

describe("revealing the chat", () => {
  it("boots to sign-in without revealing or focusing the view", async () => {
    host.executed.splice(0)
    const { panel } = await bootToSignIn()
    expect(host.executed).not.toContain(FOCUS)
    panel.dispose()
  })

  it("shows the Sign in status bar item once sign-in is waiting", async () => {
    host.statusItems.splice(0)
    const { panel } = await bootToSignIn()
    const item = host.statusItems.find((candidate) => candidate.command === "ellmgate.signIn")
    expect(item?.text).toBe("$(account) Ellmgate: Sign in")
    expect(item?.visible).toBe(true)
    panel.dispose()
  })

  it("does not reveal when sign-in is requested again", async () => {
    const gate = await import("../enterprise/gate")
    const { panel } = await bootToSignIn()
    host.executed.splice(0)
    gate.requestSignIn()
    expect(host.executed).not.toContain(FOCUS)
    panel.dispose()
  })

  it("reveals for Focus Chat and New Session, and asks to sign in first", async () => {
    const { panel } = await bootToSignIn()
    host.executed.splice(0)
    host.information.splice(0)
    await panel.reveal()
    expect(host.executed).toEqual([FOCUS])
    await panel.newSession()
    expect(host.executed).toEqual([FOCUS, FOCUS])
    expect(host.information).toEqual(["Sign in to Ellmgate to start a chat."])
    panel.dispose()
  })
})

describe("signing in to a Community console", () => {
  it("asks for a password, never the browser, for the owner's local console settings", async () => {
    const { panel } = await bootToSignIn()
    const posted: unknown[] = []
    const webview = {
      postMessage: async (message: unknown) => {
        posted.push(message)
        return true
      },
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
    } as unknown as vscode.Webview
    panel.attachWebview(webview, () => ({ dispose: () => undefined }))
    await panel.handleMessage({ type: "webviewReady" }, webview)
    expect(posted).toContainEqual({ type: "sign_in.required", method: "password" })
    expect(posted).not.toContainEqual({ type: "sign_in.required", method: "browser" })
    panel.dispose()
  })

  it("does not hand off to a browser when a stale browser request arrives", async () => {
    const { panel } = await bootToSignIn()
    host.opened.splice(0)
    host.progress.splice(0)
    const posted: unknown[] = []
    const webview = {
      postMessage: async (message: unknown) => {
        posted.push(message)
        return true
      },
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
    } as unknown as vscode.Webview
    panel.attachWebview(webview, () => ({ dispose: () => undefined }))
    await panel.handleMessage({ type: "signIn" }, webview)
    expect(host.opened).toEqual([])
    expect(host.progress).toEqual([])
    expect(posted).toEqual([{ type: "sign_in.required", method: "password" }])
    panel.dispose()
  })
})
