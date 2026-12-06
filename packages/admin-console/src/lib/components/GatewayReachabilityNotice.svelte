<script lang="ts">
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import GatewayUnreachableAlert from "./GatewayUnreachableAlert.svelte"
  import {
    canSeeGatewayReadiness,
    fetchGatewayReachable,
    showGatewayUnreachableNotice,
  } from "#lib/gateway-reachability.ts"

  const permissionFlags = $derived(page.data.permissionFlags as Record<string, boolean> | undefined)
  let reachable = $state<boolean | null>(null)

  onMount(() => {
    if (!canSeeGatewayReadiness(permissionFlags)) return
    void (async () => {
      reachable = await fetchGatewayReachable()
    })()
  })
</script>

{#if showGatewayUnreachableNotice(permissionFlags, reachable)}
  <GatewayUnreachableAlert />
{/if}
