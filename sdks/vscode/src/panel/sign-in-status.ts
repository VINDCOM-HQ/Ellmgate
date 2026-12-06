export namespace SignInStatus {
  export const TEXT = "$(account) Ellmgate: Sign in"
  export const TOOLTIP = "Sign in to Ellmgate"
  export const COMMAND = "ellmgate.signIn"

  export type Item = {
    text: string
    tooltip: unknown
    command: unknown
    show(): void
    hide(): void
  }

  export class Indicator {
    private _shown = false

    constructor(private readonly _item: Item) {
      _item.text = TEXT
      _item.tooltip = TOOLTIP
      _item.command = COMMAND
    }

    get shown(): boolean {
      return this._shown
    }

    update(signInPending: boolean): void {
      if (signInPending === this._shown) return
      this._shown = signInPending
      if (signInPending) this._item.show()
      else this._item.hide()
    }
  }
}
