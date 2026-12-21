export function SessionRenameInput(props: {
  value: string
  onInput: (value: string) => void
  onCommit: () => void
  onCancel: () => void
}) {
  return (
    <input
      type="text"
      aria-label="Chat title"
      class="min-w-0 w-full flex-1 rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground outline-none"
      value={props.value}
      ref={(el) => queueMicrotask(() => el?.select())}
      on:input={(e) => props.onInput(e.currentTarget.value)}
      on:keydown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          props.onCommit()
        } else if (e.key === "Escape") {
          e.preventDefault()
          props.onCancel()
        }
      }}
      onBlur={() => props.onCommit()}
    />
  )
}
