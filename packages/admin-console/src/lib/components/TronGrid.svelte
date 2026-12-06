<script lang="ts">
  import { onMount } from "svelte"
  import { mountTronGrid } from "#lib/tron-grid.ts"

  let canvas: HTMLCanvasElement

  onMount(() => mountTronGrid(canvas))
</script>

<canvas bind:this={canvas} class="login-tron-grid" aria-hidden="true"></canvas>
