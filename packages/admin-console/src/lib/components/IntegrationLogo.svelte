<script lang="ts">
  let {
    src,
    class: className = "",
    color = "",
  }: { src: string; class?: string; color?: string } = $props()

  const style = $derived(
    `${color ? `color: ${color}; ` : ""}-webkit-mask: url(${src}) center / contain no-repeat; mask: url(${src}) center / contain no-repeat;`,
  )
</script>

<span class="inline-block shrink-0 bg-current {className}" style={style} aria-hidden="true"></span>
