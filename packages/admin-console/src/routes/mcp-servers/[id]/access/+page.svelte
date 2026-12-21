<script lang="ts">
  import McpServerAccess from "#lib/components/mcp-servers/McpServerAccess.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <McpServerAccess serverId={page.params.id!} />
{/key}
