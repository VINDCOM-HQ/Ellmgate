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
  <path d="M8.4 4.8L11.2 6.4V9.6L8.4 11.2L5.6 9.6V6.4L8.4 4.8Z" />
  <path d="M15.6 4.8L18.4 6.4V9.6L15.6 11.2L12.8 9.6V6.4L15.6 4.8Z" />
  <path d="M12 11.2L14.8 12.8V16L12 17.6L9.2 16V12.8L12 11.2Z" />
  <path d="M8.4 17.6L11.2 19.2" />
  <path d="M15.6 17.6L12.8 19.2" />
</svg>
