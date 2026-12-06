<script lang="ts">
  let { lines = 3 }: { lines?: number } = $props()
  const widths = ["w-1/3", "w-3/5", "w-1/2", "w-2/3", "w-2/5"]
</script>

<div class="card p-6 space-y-3" aria-busy="true" aria-live="polite">
  {#each { length: lines } as _, i}
    <div class="skeleton h-4 {widths[i % widths.length]}"></div>
  {/each}
</div>
