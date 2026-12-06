import type { CommunitySignIn } from "../enterprise/community-sign-in"
import { PanelSignIn } from "../enterprise/panel-sign-in"
import type { TokenSet } from "../enterprise/types"
import type { HostToWebviewMessage } from "./protocol"

type StepMessage = Extract<HostToWebviewMessage, { readonly type: "sign_in.step" }>

export namespace PasswordSignIn {
  export type Flow = {
    readonly password: typeof PanelSignIn.password
    readonly newPassword: typeof PanelSignIn.newPassword
  }

  export type Outcome =
    | { readonly kind: "signed_in"; readonly tokens: TokenSet }
    | { readonly kind: "step"; readonly message: StepMessage }
}

const DEFAULT_FLOW: PasswordSignIn.Flow = { password: PanelSignIn.password, newPassword: PanelSignIn.newPassword }

export class PasswordSignIn {
  private _authSession: string | undefined

  constructor(private readonly _flow: PasswordSignIn.Flow = DEFAULT_FLOW) {}

  async password(config: CommunitySignIn.Config, email: string, password: string): Promise<PasswordSignIn.Outcome> {
    return this.settle(await this._flow.password(config, { email, password }))
  }

  async newPassword(config: CommunitySignIn.Config, newPassword: string): Promise<PasswordSignIn.Outcome> {
    const authSession = this._authSession
    if (!authSession) return this.settle({ kind: "credentials", notice: { code: "session_expired" } })
    return this.settle(await this._flow.newPassword(config, { authSession, newPassword }))
  }

  reset(): void {
    this._authSession = undefined
  }

  private settle(reply: PanelSignIn.Reply): PasswordSignIn.Outcome {
    this._authSession = reply.kind === "password_change" ? reply.authSession : undefined
    if (reply.kind === "signed_in") return { kind: "signed_in", tokens: reply.tokens }
    const step = reply.kind === "password_change" ? "password_change" : "credentials"
    return { kind: "step", message: { type: "sign_in.step", step, notice: reply.notice } }
  }
}
