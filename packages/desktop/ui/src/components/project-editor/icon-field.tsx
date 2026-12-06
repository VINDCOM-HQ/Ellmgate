import { Show, createSignal } from "solid-js"
import { Avatar } from "@ellmgate-ai/ui/display/avatar"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { getAvatarColors } from "@/context/workbench/workbench"
import { isImageFile, readAsDataUrl } from "./submission"

const OVERLAY =
  "absolute inset-0 z-10 flex items-center justify-center size-16 rounded-md bg-card/90 pointer-events-none transition-opacity"

export function IconField(props: {
  inputId: string
  label: string
  imageAlt: string
  hints: readonly string[]
  iconUrl: string
  fallbackName: string
  color: string
  onIcon: (url: string) => void
}) {
  const [hovered, setHovered] = createSignal(false)
  const [dropping, setDropping] = createSignal(false)
  const handle: { input?: HTMLInputElement } = {}

  const accept = async (file: File | undefined) => {
    if (!file || !isImageFile(file)) return
    const url = await readAsDataUrl(file).catch(() => "")
    if (!url) return
    props.onIcon(url)
    setHovered(false)
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDropping(false)
    void accept(event.dataTransfer?.files[0])
  }

  const onDragOver = (event: DragEvent) => {
    event.preventDefault()
    setDropping(true)
  }

  const onPress = () => {
    if (props.iconUrl && hovered()) props.onIcon("")
    else handle.input?.click()
  }

  const overlayVisible = (withImage: boolean) => hovered() && Boolean(props.iconUrl) === withImage

  return (
    <div class="flex flex-col gap-2">
      <span class="type-label-sm text-muted-foreground">{props.label}</span>
      <div class="flex items-start gap-3">
        <div class="relative" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
          <div
            class="relative size-16 rounded-md cursor-pointer transition-colors"
            classList={{
              "border-link bg-info-soft": dropping(),
              "border-border-strong": !dropping(),
              "overflow-hidden": Boolean(props.iconUrl),
            }}
            onDrop={onDrop}
            onDragOver={onDragOver}
            onDragLeave={() => setDropping(false)}
            onClick={onPress}
          >
            <Show
              when={props.iconUrl}
              fallback={
                <Avatar name={props.fallbackName} {...getAvatarColors(props.color)} class="size-full text-[32px]" />
              }
            >
              {(url) => <img src={url()} alt={props.imageAlt} class="size-full object-cover" />}
            </Show>
          </div>
          <div class={OVERLAY} classList={{ "opacity-0": !overlayVisible(false) }}>
            <Icon name="cloud-upload" size="lg" class="text-primary-foreground drop-shadow-sm" />
          </div>
          <div class={OVERLAY} classList={{ "opacity-0": !overlayVisible(true) }}>
            <Icon name="trash" size="lg" class="text-primary-foreground drop-shadow-sm" />
          </div>
        </div>
        <input
          ref={handle.input}
          id={props.inputId}
          type="file"
          accept="image/*"
          class="hidden"
          onChange={(event) => void accept(event.currentTarget.files?.[0])}
        />
        <div class="flex flex-col gap-1.5 self-center type-body-sm text-muted-foreground">
          {props.hints.map((hint) => (
            <span>{hint}</span>
          ))}
        </div>
      </div>
    </div>
  )
}
