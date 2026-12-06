<script lang="ts">
  import { SUPPORTED_ATTACHMENT_MIME_TYPES, type AttachmentForm } from "#lib/attachment-policy.ts"

  let {
    form,
    onchange,
  }: {
    form: AttachmentForm
    onchange: (next: AttachmentForm) => void
  } = $props()

  function update<K extends keyof AttachmentForm>(field: K, value: AttachmentForm[K]) {
    onchange({ ...form, [field]: value })
  }

  function toggleMime(mime: string) {
    const allowed = form.allowedMimeTypes.includes(mime)
      ? form.allowedMimeTypes.filter((type) => type !== mime)
      : [...form.allowedMimeTypes, mime]
    update("allowedMimeTypes", allowed)
  }
</script>

<div class="rounded-lg border border-[var(--ellmgate-border)] p-4 space-y-4">
  <div>
    <span class="text-sm font-medium text-[var(--ellmgate-text)]">Attachment Rules</span>
    <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">
      The gateway applies these limits to every file attached to a chat request, from the WebUI, integrations and any other client, before anything reaches a model provider. They apply to the whole deployment, so an attachment policy has no role or user targets. When several attachment policies are enabled, the strictest value of each limit applies.
    </p>
  </div>

  <div class="flex items-center gap-2">
    <input
      type="checkbox"
      id="attachment-allow"
      checked={form.allowAttachments}
      onchange={() => update("allowAttachments", !form.allowAttachments)}
    />
    <label for="attachment-allow" class="text-sm text-[var(--ellmgate-text)]">Allow attachments</label>
  </div>

  <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
    <div>
      <label for="attachment-max-file" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Per-file size limit (MB)</label>
      <input
        type="number"
        id="attachment-max-file"
        class="input-field"
        min="0.1"
        max="10"
        step="0.1"
        value={form.maxFileMb}
        disabled={!form.allowAttachments}
        oninput={(e) => update("maxFileMb", e.currentTarget.value)}
      />
      <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">0.1 to 10 MB</p>
    </div>
    <div>
      <label for="attachment-max-total" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Total size limit (MB)</label>
      <input
        type="number"
        id="attachment-max-total"
        class="input-field"
        min="0.1"
        max="30"
        step="0.1"
        value={form.maxTotalMb}
        disabled={!form.allowAttachments}
        oninput={(e) => update("maxTotalMb", e.currentTarget.value)}
      />
      <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Per message, 0.1 to 30 MB</p>
    </div>
    <div>
      <label for="attachment-max-count" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Maximum files</label>
      <input
        type="number"
        id="attachment-max-count"
        class="input-field"
        min="1"
        max="10"
        step="1"
        value={form.maxFileCount}
        disabled={!form.allowAttachments}
        oninput={(e) => update("maxFileCount", e.currentTarget.value)}
      />
      <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Per message, 1 to 10</p>
    </div>
  </div>

  <fieldset disabled={!form.allowAttachments}>
    <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Allowed file types</legend>
    <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">Leave every type unticked to allow all the types the gateway supports.</p>
    <div class="grid grid-cols-2 md:grid-cols-3 gap-1.5 mt-2">
      {#each SUPPORTED_ATTACHMENT_MIME_TYPES as mime (mime.value)}
        <label class="flex items-start gap-2 rounded-md px-2 py-1.5 cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)] transition-colors">
          <input
            type="checkbox"
            class="mt-0.5"
            checked={form.allowedMimeTypes.includes(mime.value)}
            onchange={() => toggleMime(mime.value)}
          />
          <span class="min-w-0">
            <span class="text-sm font-medium text-[var(--ellmgate-text)]">{mime.label}</span>
            <span class="block text-xs text-[var(--ellmgate-text-secondary)] font-mono truncate">{mime.value}</span>
          </span>
        </label>
      {/each}
    </div>
    <label for="attachment-other-types" class="block text-sm font-medium text-[var(--ellmgate-text)] mt-3 mb-1">Other text types</label>
    <input
      type="text"
      id="attachment-other-types"
      class="input-field font-mono text-sm"
      placeholder="e.g. text/x-python, text/x-rust"
      value={form.otherMimeTypes}
      oninput={(e) => update("otherMimeTypes", e.currentTarget.value)}
    />
    <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Separate types with commas. Any text/ subtype is accepted, plus application/toml, application/x-yaml, application/x-sh and image/jpg.</p>
  </fieldset>
</div>
