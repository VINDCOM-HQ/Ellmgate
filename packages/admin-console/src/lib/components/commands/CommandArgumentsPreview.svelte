<script lang="ts">
  import { CommandTemplate } from "@vindcom/platform-core/commands/command-template"

  let { name, template }: { name: string; template: string } = $props()

  let sample = $state("")

  const commandName = $derived(name.trim() === "" ? "name" : name.trim())
  const found = $derived(CommandTemplate.placeholders(template))
  const numbered = $derived(found.positions.filter((index) => index > 0))
  const usage = $derived(CommandTemplate.usage(commandName, template))
  const segments = $derived(CommandTemplate.preview(template, sample.trim()))
  const takesArguments = $derived(found.arguments || numbered.length > 0)
</script>

<div class="rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4 space-y-3" data-testid="command-arguments-preview">
  <div class="space-y-1">
    <p class="text-xs font-medium uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">How people run it</p>
    <p class="font-mono text-sm text-[var(--ellmgate-text)]">{usage}</p>
    {#if numbered.length > 0}
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">
        Each <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">$1</code>, <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">$2</code> takes one word, in order. The last one, <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">${numbered.at(-1)}</code>, takes the rest of the line. Put quotes around words that belong together.
      </p>
    {:else if found.arguments}
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">
        <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">$ARGUMENTS</code> is replaced with everything typed after <span class="font-mono">/{commandName}</span>.
      </p>
    {:else}
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">
        This template has no placeholders. In the TUI the command runs as soon as it is picked; Desktop and the WebUI put its name in the prompt first. Anything typed after <span class="font-mono">/{commandName}</span> is added to the end of the prompt. Add <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">$ARGUMENTS</code> to place it yourself.
      </p>
    {/if}
  </div>

  {#if template.trim() !== ""}
    <div class="space-y-1">
      <label for="cmd-sample-arguments" class="block text-xs font-medium uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">Try it</label>
      <div class="flex items-center gap-2">
        <span class="shrink-0 font-mono text-sm text-[var(--ellmgate-text)]">/{commandName}</span>
        <input
          id="cmd-sample-arguments"
          type="text"
          value={sample}
          placeholder={takesArguments ? "Type example arguments" : "Optional extra text"}
          class="input-field font-mono text-sm"
          oninput={(e) => { sample = e.currentTarget.value }}
        />
      </div>
      <p class="text-xs text-[var(--ellmgate-text-secondary)] pt-1">Prompt the agent receives</p>
      <div class="font-mono text-xs text-[var(--ellmgate-text)] bg-[var(--ellmgate-surface)]/50 rounded px-2 py-1.5 border border-[var(--ellmgate-border)] whitespace-pre-wrap break-words" data-testid="command-preview-output">{#each segments as segment}{#if segment.kind === "text"}{segment.text}{:else}<span class="badge badge-blue font-mono">output of: {segment.command}</span>{/if}{/each}</div>
      {#if segments.some((segment) => segment.kind === "shell")}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">Blocks written as <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">!`command`</code> run in the person's workspace when the command is used, under the agent's shell permissions, and their output takes their place. The preview does not run them.</p>
      {/if}
    </div>
  {/if}
</div>
