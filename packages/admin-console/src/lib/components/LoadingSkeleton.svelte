<script lang="ts">
  let {
    rows = 5,
    columns = 4,
    colspan = 0,
  }: {
    rows?: number
    columns?: number
    colspan?: number
  } = $props()
</script>

{#if colspan > 0}
  <tr>
    <td {colspan} class="p-0">
      <div class="space-y-0">
        {#each { length: rows } as _, i}
          <div class="flex gap-4 px-5 py-4 border-b border-[var(--ellmgate-border)] last:border-b-0">
            {#each { length: columns } as _, j}
              <div
                class="skeleton h-4"
                style="width: {20 + ((i + j) * 13) % 40}%; animation-delay: {(i * columns + j) * 75}ms"
              ></div>
            {/each}
          </div>
        {/each}
      </div>
    </td>
  </tr>
{:else}
  {#each { length: rows } as _, i}
    <tr>
      {#each { length: columns } as _, j}
        <td class="px-5 py-4">
          <div
            class="skeleton h-4"
            style="width: {40 + ((i + j) * 17) % 50}%; animation-delay: {(i * columns + j) * 75}ms"
          ></div>
        </td>
      {/each}
    </tr>
  {/each}
{/if}
