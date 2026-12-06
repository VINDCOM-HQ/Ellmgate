export class SignInQueue {
  private _running: Promise<void> | undefined

  async exclusive(run: () => Promise<void>): Promise<void> {
    if (this._running) return
    await this.start(run)
  }

  async after(run: () => Promise<void>): Promise<void> {
    while (this._running) await this._running.catch(() => undefined)
    await this.start(run)
  }

  private async start(run: () => Promise<void>): Promise<void> {
    const running = run()
    this._running = running
    try {
      await running
    } finally {
      if (this._running === running) this._running = undefined
    }
  }
}
