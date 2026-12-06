import { createMemo, createSignal, Show } from "solid-js"
import type { Artifact } from "@/utils/artifacts"
import { ARTIFACT_SANDBOX, artifactPreviewSrcDoc } from "./artifact-preview-csp"

export function ArtifactPreview(props: { artifact: Artifact }) {
  const [open, setOpen] = createSignal(false)
  const srcDoc = createMemo(() => artifactPreviewSrcDoc(props.artifact, ARTIFACT_SANDBOX))
  const label = () => (props.artifact.kind === "svg" ? "SVG preview" : "HTML preview")

  return (
    <div class="mt-2 w-full overflow-hidden rounded-lg border border-border">
      <button
        type="button"
        class="flex w-full items-center justify-between px-3 py-1.5 type-body-sm text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground"
        aria-expanded={open()}
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          {open() ? "Hide" : "Show"} {label()}
        </span>
        <span class="text-11-regular text-subtle-foreground">sandboxed</span>
      </button>
      <Show when={open()}>
        <iframe title={label()} class="h-80 w-full border-0 bg-white" sandbox={ARTIFACT_SANDBOX} srcdoc={srcDoc()} />
      </Show>
    </div>
  )
}
