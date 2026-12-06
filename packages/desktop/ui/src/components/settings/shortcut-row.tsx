export function ShortcutRow(props: {
  id: string
  title: string
  recording: boolean
  current: string
  prompt: string
  onToggle: () => void
}) {
  const tone = () =>
    props.recording
      ? "border border-border bg-inset text-muted-foreground"
      : "bg-inset text-subtle-foreground hover:bg-raised-hover active:bg-raised-active"
  return (
    <div class="flex items-center justify-between gap-4 py-3 border-b border-border last:border-none">
      <span class="type-body text-foreground">{props.title}</span>
      <button
        type="button"
        data-keybind-id={props.id}
        class={`h-8 px-3 rounded-md type-body-sm transition-colors ${tone()}`}
        onClick={() => props.onToggle()}
      >
        {props.recording ? props.prompt : props.current}
      </button>
    </div>
  )
}
