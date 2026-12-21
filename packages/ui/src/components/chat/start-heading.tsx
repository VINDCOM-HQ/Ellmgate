import { createSignal } from "solid-js"
import "./start-heading.css"

export function ChatStartHeading(props: { title: string; mark: string; logo?: string | null }) {
  const [failedLogo, setFailedLogo] = createSignal("")
  const customLogo = () => props.logo?.trim() ?? ""
  const mark = () => (customLogo() && customLogo() !== failedLogo() ? customLogo() : props.mark)
  return (
    <div data-component="chat-start-heading">
      <img
        src={mark()}
        alt=""
        draggable={false}
        onError={() => setFailedLogo(customLogo())}
      />
      <h1>{props.title}</h1>
    </div>
  )
}
