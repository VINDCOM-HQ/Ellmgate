import { commands } from "./bindings"

export async function endCurrentSession(): Promise<void> {
  await commands.signOut(null).catch(() => undefined)
}
