<script lang="ts">
  import type { Config } from "dompurify"
  import { Marked } from "marked"
  import { createModelOutputSanitizer, modelImageRenderer } from "#lib/markdown/model-output-sanitizer.ts"

  const markdown = new Marked({ gfm: true, breaks: true, async: false, renderer: { image: modelImageRenderer } })

  const sanitizeConfig: Config = {
    USE_PROFILES: { html: true },
    SANITIZE_NAMED_PROPS: true,
    SANITIZE_DOM: true,
    FORBID_TAGS: ["style", "iframe", "object", "embed", "form", "link", "base"],
    FORBID_CONTENTS: ["style", "script"],
    FORBID_ATTR: ["formaction", "srcdoc"],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|#|\/(?!\/))/i,
    ALLOW_UNKNOWN_PROTOCOLS: false,
  }

  const sanitize = createModelOutputSanitizer(sanitizeConfig)

  let { text = "" }: { text?: string } = $props()

  const html = $derived.by(() => {
    const trimmed = text.trim()
    if (!trimmed) return ""
    const parsed = markdown.parse(trimmed)
    return sanitize(typeof parsed === "string" ? parsed : "")
  })
</script>

{#if html}
  <div class="console-assistant-markdown">{@html html}</div>
{/if}
