import type { ComponentChildren } from "preact"

function Icon(props: { size?: number; children: ComponentChildren }) {
  const size = props.size ?? 18
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  )
}

export function ArrowUpIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="m5 12 7-7 7 7" />
      <path d="M12 19V5" />
    </Icon>
  )
}

export function ArrowLeftIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="m12 19-7-7 7-7" />
      <path d="M19 12H5" />
    </Icon>
  )
}

export function SquareIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <rect width="16" height="16" x="4" y="4" rx="2" />
    </Icon>
  )
}

export function ChevronRightIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="m9 18 6-6-6-6" />
    </Icon>
  )
}

export function XIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Icon>
  )
}

export function PlusIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </Icon>
  )
}

export function CircleAlertIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </Icon>
  )
}

export function TriangleAlertIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </Icon>
  )
}

export function InfoIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </Icon>
  )
}

export function ShieldAlertIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </Icon>
  )
}

export function ChevronDownIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  )
}

export function ArrowDownIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="M12 5v14" />
      <path d="m19 12-7 7-7-7" />
    </Icon>
  )
}

export function RefreshIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </Icon>
  )
}

export function LockIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </Icon>
  )
}

export function ExternalLinkIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </Icon>
  )
}

export function PaperclipIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </Icon>
  )
}

export function BookIcon(props: { size?: number }) {
  return (
    <Icon size={props.size}>
      <path d="M12 7v14" />
      <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
    </Icon>
  )
}
