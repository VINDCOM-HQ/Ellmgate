<script lang="ts">
  import type { Snippet } from "svelte"

  let {
    variant = "gray",
    children,
  }: {
    variant?: "green" | "red" | "blue" | "purple" | "amber" | "cyan" | "gray"
    children: Snippet
  } = $props()

  const variantClass = $derived(`badge-${variant}`)
</script>

<span class="badge {variantClass}">
  {@render children()}
</span>
