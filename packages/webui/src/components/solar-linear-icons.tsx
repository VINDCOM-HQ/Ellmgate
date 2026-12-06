import type { JSX } from "solid-js"

type SolarIconProps = {
  class?: string
  size?: number
  "data-rtl-flip"?: "" | boolean
}

function SolarRoot(
  props: SolarIconProps & {
    body: string
    width?: number
    height?: number
  },
): JSX.Element {
  return (
    <svg
      class={props.class}
      width={props.width ?? props.size ?? 24}
      height={props.height ?? props.size ?? 24}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-rtl-flip={props["data-rtl-flip"]}
      innerHTML={props.body}
    />
  )
}

const PLAIN_2_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="m17.498 18.485l3.13-9.391c1.248-3.745 1.873-5.618.884-6.606c-.988-.989-2.86-.364-6.606.884l-9.331 3.11c-2.082.694-3.123 1.041-3.439 1.804q-.112.271-.133.564c-.059.824.717 1.6 2.269 3.151l.283.283c.254.254.382.382.478.523c.19.28.297.607.31.945c.008.171-.019.35-.072.705c-.196 1.304-.294 1.956-.179 2.458c.23 1 1.004 1.785 2 2.028c.5.123 1.154.034 2.46-.143l.072-.01c.368-.05.552-.075.729-.064c.32.019.63.124.898.303c.147.098.279.23.541.492l.252.252c1.51 1.51 2.265 2.265 3.066 2.226c.22-.011.438-.062.64-.152c.734-.323 1.072-1.336 1.747-3.362Z"/><path stroke-linecap="round" d="M6 18L21 3"/></g>'

const CHAT_ROUND_LINE_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2S2 6.477 2 12c0 1.6.376 3.112 1.043 4.453c.178.356.237.763.134 1.148l-.595 2.226a1.3 1.3 0 0 0 1.591 1.592l2.226-.596a1.63 1.63 0 0 1 1.149.133A9.96 9.96 0 0 0 12 22Z"/><path stroke-linecap="round" d="M8 10.5h8M8 14h5.5"/></g>'

const INFO_CIRCLE_LINEAR =
  '<g fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5"/><path stroke="currentColor" stroke-linecap="round" stroke-width="1.5" d="M12 17v-6"/><circle cx="1" cy="1" r="1" fill="currentColor" transform="matrix(1 0 0 -1 11 9)"/></g>'

const FOLDER_2_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" d="M22 11H2"/><path d="M2 6.95c0-.883 0-1.324.07-1.692A4 4 0 0 1 5.257 2.07C5.626 2 6.068 2 6.95 2c.386 0 .58 0 .766.017a4 4 0 0 1 2.18.904c.144.119.28.255.554.529L11 4c.816.816 1.224 1.224 1.712 1.495a4 4 0 0 0 .848.352C14.098 6 14.675 6 15.828 6h.374c2.632 0 3.949 0 4.804.77q.119.105.224.224c.77.855.77 2.172.77 4.804V14c0 3.771 0 5.657-1.172 6.828S17.771 22 14 22h-4c-3.771 0-5.657 0-6.828-1.172S2 17.771 2 14z"/></g>'

const SIDEBAR_MINIMALISTIC_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 11c0-3.771 0-5.657 1.172-6.828S6.229 3 10 3h4c3.771 0 5.657 0 6.828 1.172S22 7.229 22 11v2c0 3.771 0 5.657-1.172 6.828S17.771 21 14 21h-4c-3.771 0-5.657 0-6.828-1.172S2 16.771 2 13z"/><path stroke-linecap="round" d="M15 21V3"/></g>'

const SIDEBAR_MINIMALISTIC_LINEAR_CLOSE = `<g transform="matrix(-1 0 0 1 24 0)">${SIDEBAR_MINIMALISTIC_LINEAR}</g>`

const LOGOUT_2_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.5"><path d="M9.002 7c.012-2.175.109-3.353.877-4.121C10.758 2 12.172 2 15 2h1c2.829 0 4.243 0 5.122.879C22 3.757 22 5.172 22 8v8c0 2.828 0 4.243-.878 5.121C20.242 22 18.829 22 16 22h-1c-2.828 0-4.242 0-5.121-.879c-.768-.768-.865-1.946-.877-4.121"/><path stroke-linejoin="round" d="M15 12H2m0 0l3.5-3M2 12l3.5 3"/></g>'

const TRASH_BIN_2_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" d="M20.5 6h-17m15.333 2.5l-.46 6.9c-.177 2.654-.265 3.981-1.13 4.79s-2.196.81-4.856.81h-.774c-2.66 0-3.991 0-4.856-.81c-.865-.809-.954-2.136-1.13-4.79l-.46-6.9"/><path d="M6.5 6h.11a2 2 0 0 0 1.83-1.32l.034-.103l.097-.291c.083-.249.125-.373.18-.479a1.5 1.5 0 0 1 1.094-.788C9.962 3 10.093 3 10.355 3h3.29c.262 0 .393 0 .51.019a1.5 1.5 0 0 1 1.094.788c.055.106.097.23.18.479l.097.291A2 2 0 0 0 17.5 6"/></g>'

const PEN_2_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></g>'

const ALT_ARROW_DOWN_LINEAR =
  '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="m19 9l-7 6l-7-6"/>'

const COPY_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 11c0-2.828 0-4.243.879-5.121C7.757 5 9.172 5 12 5h3c2.828 0 4.243 0 5.121.879C21 6.757 21 8.172 21 11v5c0 2.828 0 4.243-.879 5.121C19.243 22 17.828 22 15 22h-3c-2.828 0-4.243 0-5.121-.879C6 20.243 6 18.828 6 16z"/><path d="M6 19a3 3 0 0 1-3-3v-6c0-3.771 0-5.657 1.172-6.828S7.229 2 11 2h4a3 3 0 0 1 3 3"/></g>'

const SMILE_CIRCLE_LINEAR =
  '<g fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5"/><path stroke="currentColor" stroke-linecap="round" stroke-width="1.5" d="M9 16c.85.63 1.885 1 3 1s2.15-.37 3-1"/><path fill="currentColor" d="M16 10.5c0 .828-.448 1.5-1 1.5s-1-.672-1-1.5s.448-1.5 1-1.5s1 .672 1 1.5"/><ellipse cx="9" cy="10.5" fill="currentColor" rx="1" ry="1.5"/></g>'

const SAD_CIRCLE_LINEAR =
  '<g fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5"/><path stroke="currentColor" stroke-linecap="round" stroke-width="1.5" d="M9 17c.85-.63 1.885-1 3-1s2.15.37 3 1"/><ellipse cx="15" cy="10.5" fill="currentColor" rx="1" ry="1.5"/><ellipse cx="9" cy="10.5" fill="currentColor" rx="1" ry="1.5"/></g>'

const SHARE_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9 12a2.5 2.5 0 1 1-5 0a2.5 2.5 0 0 1 5 0Z"/><path stroke-linecap="round" d="M14 6.5L9 10m5 7.5L9 14"/><path d="M19 18.5a2.5 2.5 0 1 1-5 0a2.5 2.5 0 0 1 5 0Zm0-13a2.5 2.5 0 1 1-5 0a2.5 2.5 0 0 1 5 0Z"/></g>'

const RESTART_LINEAR =
  '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="m18.364 8.05l-.707-.707a8 8 0 1 0 2.28 4.658m-1.573-3.95h-4.243m4.243 0V3.807"/>'

const STARS_MINIMALISTIC_LINEAR =
  '<g fill="none" stroke="currentColor"><path stroke-width="1.5" d="M10.08 7.897C11.157 5.966 11.695 5 12.5 5s1.343.966 2.42 2.897l.278.5c.306.549.46.823.698 1.004s.535.248 1.13.383l.54.122c2.091.473 3.137.71 3.385 1.51c.249.8-.464 1.633-1.89 3.3l-.368.43c-.405.474-.607.711-.699 1.004c-.09.293-.06.609.001 1.24l.056.576c.216 2.224.323 3.336-.328 3.83s-1.63.044-3.587-.857l-.507-.234c-.556-.256-.834-.384-1.129-.384s-.573.128-1.13.384l-.506.234c-1.957.9-2.936 1.352-3.587.857c-.651-.494-.543-1.606-.328-3.83l.056-.575c.061-.632.092-.948 0-1.24c-.09-.294-.293-.53-.698-1.004l-.369-.432c-1.425-1.666-2.138-2.5-1.89-3.3c.25-.8 1.295-1.036 3.386-1.509l.54-.122c.595-.135.892-.202 1.13-.383c.239-.18.392-.455.698-1.004z"/><path stroke-linejoin="round" d="M4.99 2s.288 1.458.92 2.085C6.54 4.712 8 4.99 8 4.99s-1.458.288-2.085.92C5.288 6.54 5.01 8 5.01 8s-.288-1.458-.92-2.085C3.46 5.288 2 5.01 2 5.01s1.458-.288 2.085-.92C4.712 3.46 4.99 2 4.99 2Z"/><path stroke-linecap="round" stroke-width="1.5" d="M18 5h2m-1 1V4"/></g>'

const CPU_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" d="M9 2v2m6-2v2M9 20v2m6-2v2M2 9h2m-2 6h2m18-6h2m-2 6h2"/><path d="M8 4h8a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z"/></g>'

const USER_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="6" r="4"/><path d="M20 17.5c0 2.485 0 4.5-8 4.5s-8-2.015-8-4.5S7.582 13 12 13s8 2.015 8 4.5Z"/></g>'

const GLOBAL_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="M22 12a10 10 0 1 1-20.001 0A10 10 0 0 1 22 12Z"/><path d="M16 12c0 1.313-.104 2.614-.305 3.827c-.2 1.213-.495 2.315-.867 3.244c-.371.929-.812 1.665-1.297 2.168c-.486.502-1.006.761-1.531.761s-1.045-.259-1.53-.761c-.486-.503-.927-1.24-1.298-2.168c-.372-.929-.667-2.03-.868-3.244A23.6 23.6 0 0 1 8 12c0-1.313.103-2.614.304-3.827s.496-2.315.868-3.244c.371-.929.812-1.665 1.297-2.168C10.955 2.26 11.475 2 12 2s1.045.259 1.53.761c.486.503.927 1.24 1.298 2.168c.372.929.667 2.03.867 3.244C15.897 9.386 16 10.687 16 12Z"/><path stroke-linecap="round" d="M2 12h20"/></g>'

const SHIELD_CHECK_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 10.417c0-3.198 0-4.797.378-5.335c.377-.537 1.88-1.052 4.887-2.081l.573-.196C10.405 2.268 11.188 2 12 2s1.595.268 3.162.805l.573.196c3.007 1.029 4.51 1.544 4.887 2.081C21 5.62 21 7.22 21 10.417v1.574c0 5.638-4.239 8.375-6.899 9.536C13.38 21.842 13.02 22 12 22s-1.38-.158-2.101-.473C7.239 20.365 3 17.63 3 11.991z"/><path stroke-linecap="round" stroke-linejoin="round" d="m9.5 12.4l1.429 1.6l3.571-4"/></g>'

const LOCK_KEYHOLE_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 16c0-2.828 0-4.243.879-5.121C3.757 10 5.172 10 8 10h8c2.828 0 4.243 0 5.121.879C22 11.757 22 13.172 22 16s0 4.243-.879 5.121C20.243 22 18.828 22 16 22H8c-2.828 0-4.243 0-5.121-.879C2 20.243 2 18.828 2 16Z"/><circle cx="12" cy="16" r="2"/><path stroke-linecap="round" d="M6 10V8a6 6 0 1 1 12 0v2"/></g>'

const CHECK_CIRCLE_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><path stroke-linecap="round" stroke-linejoin="round" d="m8.5 12.5l2 2l5-5"/></g>'

const DANGER_CIRCLE_LINEAR =
  '<g fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5"/><path stroke="currentColor" stroke-linecap="round" stroke-width="1.5" d="M12 7v6"/><circle cx="12" cy="16" r="1" fill="currentColor"/></g>'

const LAPTOP_MINIMALISTIC_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 9c0-2.828 0-4.243.879-5.121C4.757 3 6.172 3 9 3h6c2.828 0 4.243 0 5.121.879C21 4.757 21 6.172 21 9v5c0 1.886 0 2.828-.586 3.414S18.886 18 17 18H7c-1.886 0-2.828 0-3.414-.586S3 15.886 3 14z"/><path stroke-linecap="round" d="M22 21H2m13-6H9"/></g>'

const UPLOAD_MINIMALISTIC_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><path d="M3 15c0 2.828 0 4.243.879 5.121C4.757 21 6.172 21 9 21h6c2.828 0 4.243 0 5.121-.879C21 19.243 21 17.828 21 15m-9 1V3m0 0l4 4.375M12 3L8 7.375"/></g>'

const ADD_CIRCLE_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><path stroke-linecap="round" d="M15 12h-3m0 0H9m3 0V9m0 3v3"/></g>'

const TUNING_2_LINEAR =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9.5 14a3 3 0 1 1 0 6a3 3 0 0 1 0-6Zm5-10a3 3 0 1 0 0 6a3 3 0 0 0 0-6Z"/><path stroke-linecap="round" d="M15 16.959h7m-13-10H2m0 10h2m18-10h-2"/></g>'

export function SolarSendPlain2(props: SolarIconProps) {
  return <SolarRoot {...props} body={PLAIN_2_LINEAR} size={props.size ?? 18} />
}

export function SolarChatRoundLine(props: SolarIconProps) {
  return <SolarRoot {...props} body={CHAT_ROUND_LINE_LINEAR} size={props.size ?? 20} />
}

export function SolarInfoCircle(props: SolarIconProps) {
  return <SolarRoot {...props} body={INFO_CIRCLE_LINEAR} size={props.size ?? 20} />
}

export function SolarFolder2(props: SolarIconProps) {
  return <SolarRoot {...props} body={FOLDER_2_LINEAR} size={props.size ?? 20} />
}

export function SolarSidebarOpen(props: SolarIconProps) {
  return (
    <SolarRoot
      {...props}
      class={[props.class, "shrink-0"].filter(Boolean).join(" ") || undefined}
      body={SIDEBAR_MINIMALISTIC_LINEAR}
      width={20}
      height={20}
      data-rtl-flip=""
    />
  )
}

export function SolarSidebarClose(props: SolarIconProps) {
  return (
    <SolarRoot
      {...props}
      class={[props.class, "shrink-0"].filter(Boolean).join(" ") || undefined}
      body={SIDEBAR_MINIMALISTIC_LINEAR_CLOSE}
      width={20}
      height={20}
      data-rtl-flip=""
    />
  )
}

export function SolarLogout2(props: SolarIconProps) {
  return <SolarRoot {...props} body={LOGOUT_2_LINEAR} size={props.size ?? 16} />
}

export function SolarTrashBin2(props: SolarIconProps) {
  return <SolarRoot {...props} body={TRASH_BIN_2_LINEAR} size={props.size ?? 16} />
}

export function SolarAltArrowDown(props: SolarIconProps) {
  return <SolarRoot {...props} body={ALT_ARROW_DOWN_LINEAR} size={props.size ?? 16} />
}

export function SolarPen2(props: SolarIconProps) {
  return <SolarRoot {...props} body={PEN_2_LINEAR} size={props.size ?? 16} />
}

export function SolarCopy(props: SolarIconProps) {
  return <SolarRoot {...props} body={COPY_LINEAR} size={props.size ?? 16} />
}

export function SolarSmileCircle(props: SolarIconProps) {
  return <SolarRoot {...props} body={SMILE_CIRCLE_LINEAR} size={props.size ?? 16} />
}

export function SolarSadCircle(props: SolarIconProps) {
  return <SolarRoot {...props} body={SAD_CIRCLE_LINEAR} size={props.size ?? 16} />
}

export function SolarShare(props: SolarIconProps) {
  return <SolarRoot {...props} body={SHARE_LINEAR} size={props.size ?? 16} />
}

export function SolarRestart(props: SolarIconProps) {
  return <SolarRoot {...props} body={RESTART_LINEAR} size={props.size ?? 16} />
}

export function SolarStarsMinimalistic(props: SolarIconProps) {
  return <SolarRoot {...props} body={STARS_MINIMALISTIC_LINEAR} size={props.size ?? 18} />
}

export function SolarCpu(props: SolarIconProps) {
  return <SolarRoot {...props} body={CPU_LINEAR} size={props.size ?? 18} />
}

export function SolarUser(props: SolarIconProps) {
  return <SolarRoot {...props} body={USER_LINEAR} size={props.size ?? 18} />
}

export function SolarGlobal(props: SolarIconProps) {
  return <SolarRoot {...props} body={GLOBAL_LINEAR} size={props.size ?? 24} />
}

export function SolarShieldCheck(props: SolarIconProps) {
  return <SolarRoot {...props} body={SHIELD_CHECK_LINEAR} size={props.size ?? 24} />
}

export function SolarLockKeyhole(props: SolarIconProps) {
  return <SolarRoot {...props} body={LOCK_KEYHOLE_LINEAR} size={props.size ?? 24} />
}

export function SolarCheckCircle(props: SolarIconProps) {
  return <SolarRoot {...props} body={CHECK_CIRCLE_LINEAR} size={props.size ?? 24} />
}

export function SolarDangerCircle(props: SolarIconProps) {
  return <SolarRoot {...props} body={DANGER_CIRCLE_LINEAR} size={props.size ?? 24} />
}

export function SolarLaptopMinimalistic(props: SolarIconProps) {
  return <SolarRoot {...props} body={LAPTOP_MINIMALISTIC_LINEAR} size={props.size ?? 24} />
}

export function SolarUploadMinimalistic(props: SolarIconProps) {
  return <SolarRoot {...props} body={UPLOAD_MINIMALISTIC_LINEAR} size={props.size ?? 20} />
}

export function SolarAddCircle(props: SolarIconProps) {
  return <SolarRoot {...props} body={ADD_CIRCLE_LINEAR} size={props.size ?? 20} />
}

export function SolarTuning2(props: SolarIconProps) {
  return <SolarRoot {...props} body={TUNING_2_LINEAR} size={props.size ?? 18} />
}
