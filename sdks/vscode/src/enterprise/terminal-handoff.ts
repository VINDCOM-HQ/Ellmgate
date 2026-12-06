import { needsPasswordFile, type TerminalConnection } from "./launch-gate"

export type PasswordHandoff = { readonly path: string; readonly dispose: () => void }

export async function openWithPasswordHandoff<T>(input: {
  readonly connection: TerminalConnection
  readonly create: (password: string) => Promise<PasswordHandoff>
  readonly open: (passwordFile: string | undefined) => T
  readonly whenClosed: (opened: T, cleanup: () => void) => void
}): Promise<T> {
  const credential = needsPasswordFile(input.connection)
  if (credential === undefined) return input.open(undefined)
  const handoff = await input.create(credential)
  try {
    const opened = input.open(handoff.path)
    input.whenClosed(opened, handoff.dispose)
    return opened
  } catch (error) {
    handoff.dispose()
    throw error
  }
}
