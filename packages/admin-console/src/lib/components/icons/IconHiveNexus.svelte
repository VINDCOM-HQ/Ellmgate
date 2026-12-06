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
  <path d="M12 6L15 7.7V11.3L12 13L9 11.3V7.7L12 6Z" />
  <circle cx="4.8" cy="12" r="1.3" />
  <circle cx="19.2" cy="12" r="1.3" />
  <circle cx="8.2" cy="18.2" r="1.3" />
  <circle cx="15.8" cy="18.2" r="1.3" />
  <path d="M10 10.3L6 11.5" />
  <path d="M14 10.3L18 11.5" />
  <path d="M11 12.6L8.8 16.9" />
  <path d="M13 12.6L15.2 16.9" />
</svg>
