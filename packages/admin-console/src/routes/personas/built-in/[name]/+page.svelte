<script lang="ts">
  import { page } from "$app/state"
  import BuiltInAgentView from "../../BuiltInAgentView.svelte"
  let { data } = $props()
</script>

<svelte:head><title>{data.summary.name} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
{#key data.summary.name}
  <BuiltInAgentView summary={data.summary} availability={data.availability} switchedOff={data.switchedOff} canManage={data.canManage} audience={data.audience} keptCopyId={data.keptCopyId} usage={data.usage} />
{/key}
