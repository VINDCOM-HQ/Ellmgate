export function ThinkingIndicator(props: { logoSrc: string; label?: string; detail?: string }) {
  const detail = () => props.detail?.trim() ?? ""

  return (
    <div class="webui-thinking-status flex min-w-0 items-start gap-2.5 py-0.5">
      <img
        src={props.logoSrc}
        alt=""
        draggable={false}
        class="webui-thinking-logo h-9 w-9 shrink-0 rounded-lg object-contain"
        aria-hidden="true"
      />
      <div class="min-w-0 flex-1">
        <p class="type-label text-muted-foreground">{props.label ?? "Thinking…"}</p>
        {detail().length > 0 ? (
          <p class="webui-thinking-detail webui-scroll mt-1 whitespace-pre-wrap break-words text-13-regular text-subtle-foreground">
            {detail()}
          </p>
        ) : null}
      </div>
    </div>
  )
}
