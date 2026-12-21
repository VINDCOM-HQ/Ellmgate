import { ChatStartBackdrop } from "@ellmgate-ai/ui/chat/start-backdrop"
import { useTheme } from "@ellmgate-ai/ui/theme"

export function HomeBackdrop() {
  const { mode } = useTheme()
  return <ChatStartBackdrop dark={mode() === "dark"} />
}
