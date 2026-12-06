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
  <path d="M7 10.5C7 7.5 9.2 5 12 5C14.8 5 17 7.5 17 10.5" />
  <path d="M5.5 13H18.5" />
  <path d="M4.8 16H19.2" />
  <path d="M6 19H18" />
  <path d="M8 10.5H16L18.5 19.5H5.5L8 10.5Z" />
  <circle cx="12" cy="14.8" r="1.4" />
</svg>
