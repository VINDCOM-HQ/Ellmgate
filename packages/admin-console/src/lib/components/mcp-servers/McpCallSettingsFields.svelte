<script lang="ts">
  import { MCP_ANNOTATION_TRUST_LEVELS, type McpAnnotationTrust } from "@vindcom/platform-core/schemas/mcp-tool-severity"
  import {
    MCP_CALL_SETTINGS_HELP,
    MCP_TIMEOUT_MAX_SECONDS,
    MCP_TIMEOUT_MIN_SECONDS,
    type McpCallSettingsForm,
  } from "./mcp-call-settings-form"

  let { settings = $bindable() }: { settings: McpCallSettingsForm } = $props()

  const TRUST_LABELS: Readonly<Record<McpAnnotationTrust, string>> = {
    untrusted: "Untrusted (recommended)",
    trusted: "Trusted",
  }

  function trustOf(value: string): McpAnnotationTrust {
    return MCP_ANNOTATION_TRUST_LEVELS.find((level) => level === value) ?? "untrusted"
  }
</script>

<div class="rounded-lg border border-[var(--ellmgate-border)] p-4 space-y-3">
  <h3 class="text-sm font-medium text-[var(--ellmgate-text)]">Tool calls</h3>
  <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
    <div>
      <label for="mcp-connect-timeout" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
        Connect timeout (seconds)
      </label>
      <input
        id="mcp-connect-timeout"
        type="number"
        inputmode="numeric"
        min={MCP_TIMEOUT_MIN_SECONDS}
        max={MCP_TIMEOUT_MAX_SECONDS}
        step="1"
        class="input-field"
        value={settings.connectTimeoutSeconds}
        aria-describedby="mcp-connect-timeout-help"
        oninput={(e) => { settings = { ...settings, connectTimeoutSeconds: e.currentTarget.value } }}
      />
      <p id="mcp-connect-timeout-help" class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
        {MCP_CALL_SETTINGS_HELP.connectTimeout}
      </p>
    </div>
    <div>
      <label for="mcp-tool-call-timeout" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
        Tool call timeout (seconds)
      </label>
      <input
        id="mcp-tool-call-timeout"
        type="number"
        inputmode="numeric"
        min={MCP_TIMEOUT_MIN_SECONDS}
        max={MCP_TIMEOUT_MAX_SECONDS}
        step="1"
        class="input-field"
        value={settings.toolCallTimeoutSeconds}
        aria-describedby="mcp-tool-call-timeout-help"
        oninput={(e) => { settings = { ...settings, toolCallTimeoutSeconds: e.currentTarget.value } }}
      />
      <p id="mcp-tool-call-timeout-help" class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
        {MCP_CALL_SETTINGS_HELP.toolCallTimeout}
      </p>
    </div>
  </div>
  <div>
    <label for="mcp-annotation-trust" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
      Tool annotations
    </label>
    <select
      id="mcp-annotation-trust"
      class="input-field"
      value={settings.annotationTrust}
      aria-describedby="mcp-annotation-trust-help"
      onchange={(e) => { settings = { ...settings, annotationTrust: trustOf(e.currentTarget.value) } }}
    >
      {#each MCP_ANNOTATION_TRUST_LEVELS as level (level)}
        <option value={level}>{TRUST_LABELS[level]}</option>
      {/each}
    </select>
    <p id="mcp-annotation-trust-help" class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
      {MCP_CALL_SETTINGS_HELP.annotationTrust}
    </p>
  </div>
  <div>
    <div class="flex items-center gap-2">
      <input
        type="checkbox"
        id="mcp-capture-payloads"
        checked={settings.capturePayloads}
        aria-describedby="mcp-capture-payloads-help"
        onchange={() => { settings = { ...settings, capturePayloads: !settings.capturePayloads } }}
      />
      <label for="mcp-capture-payloads" class="text-sm text-[var(--ellmgate-text)]">Capture tool calls</label>
    </div>
    <p id="mcp-capture-payloads-help" class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
      {MCP_CALL_SETTINGS_HELP.capturePayloads}
    </p>
  </div>
</div>
