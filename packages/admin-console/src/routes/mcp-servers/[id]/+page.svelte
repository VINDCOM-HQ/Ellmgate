<script lang="ts">
  import McpServerDetail from "#lib/components/mcp-servers/McpServerDetail.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname + page.url.search}
  <McpServerDetail serverId={page.params.id} />
{/key}
