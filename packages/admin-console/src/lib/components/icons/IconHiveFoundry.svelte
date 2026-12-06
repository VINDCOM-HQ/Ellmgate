<script lang="ts">
  let { class: className = "", strokeWidth = 1.8 }: { class?: string; strokeWidth?: number } = $props()
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  class={className}
  width="24"
  height="24"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={strokeWidth}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d="M6 16H17.5L15.8 19H4.8L6 16Z" />
  <path d="M8.5 13H17L16.2 16H6L8.5 13Z" />
  <path d="M12.3 5.2L18.8 11.7" />
  <path d="M10.7 6.8L12.7 4.8C13.2 4.3 14 4.3 14.5 4.8L19.2 9.5C19.7 10 19.7 10.8 19.2 11.3L17.2 13.3" />
</svg>
