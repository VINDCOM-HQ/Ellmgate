<script lang="ts">
  import type { Config } from "dompurify"
  import { Marked } from "marked"
  import { createModelOutputSanitizer, modelImageRenderer } from "#lib/markdown/model-output-sanitizer.ts"

  const sanitizeConfig: Config = {
    USE_PROFILES: { html: true },
    SANITIZE_DOM: true,
    SANITIZE_NAMED_PROPS: true,
    FORBID_TAGS: [
      "style",
      "script",
      "iframe",
      "object",
      "embed",
      "form",
      "input",
      "button",
      "link",
      "base",
      "meta",
      "img",
      "svg",
      "math",
      "video",
      "audio",
      "picture",
      "source",
    ],
    FORBID_CONTENTS: ["style", "script"],
    FORBID_ATTR: ["style", "formaction", "srcdoc", "src", "srcset", "background"],
    ALLOWED_URI_REGEXP: /^(?:https:|mailto:|#)/i,
    ALLOW_UNKNOWN_PROTOCOLS: false,
  }

  let { text = "" }: { text?: string } = $props()

  function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)
  }

  const markdown = new Marked({
    gfm: true,
    breaks: true,
    async: false,
    renderer: {
      html: (token) => escapeHtml(token.text),
      image: modelImageRenderer,
    },
  })

  const sanitize = createModelOutputSanitizer(sanitizeConfig)

  const html = $derived.by(() => {
    const trimmed = text.trim()
    if (!trimmed) return ""
    const parsed = markdown.parse(trimmed)
    return sanitize(typeof parsed === "string" ? parsed : "")
  })
</script>

{#if html}
  <div class="session-export-markdown text-sm leading-relaxed text-[var(--ellmgate-text)]">{@html html}</div>
{:else if text.trim()}
  <pre class="whitespace-pre-wrap text-sm text-[var(--ellmgate-text)]">{text}</pre>
{/if}

<style>
  .session-export-markdown :global(a) {
    color: var(--primary);
    text-decoration: underline;
  }
  .session-export-markdown :global(pre),
  .session-export-markdown :global(code) {
    font-family: var(--font-mono);
    background: var(--muted);
    border-radius: 0.375rem;
  }
  .session-export-markdown :global(pre) {
    padding: 0.75rem;
    overflow-x: auto;
  }
  .session-export-markdown :global(code) {
    padding: 0.1rem 0.3rem;
  }
  .session-export-markdown :global(p + p) {
    margin-top: 0.5rem;
  }
  .session-export-markdown :global(ul),
  .session-export-markdown :global(ol) {
    padding-left: 1.25rem;
    list-style: revert;
  }
</style>
