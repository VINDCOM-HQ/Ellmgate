import { type ComponentProps, type JSX, Show } from "solid-js"

const LOGO_SRC = "/logo-mark-eg.svg"
const BRAND_NAME = "Ellmgate"
const MARK_OPTICAL_SCALE = "scale(1.2)"

type ImgRef = ComponentProps<"img">["ref"]
type LogoUrl = string | null | undefined

const extraClass = (name: string | undefined) => (name ? { [name]: true } : {})

const containedMark: JSX.CSSProperties = { "object-fit": "contain", transform: MARK_OPTICAL_SCALE }

const wordmarkStyle: JSX.CSSProperties = {
  color: "var(--muted-foreground)",
  "font-family": "system-ui, -apple-system, sans-serif",
  "font-size": "22px",
  "font-weight": "600",
  "letter-spacing": "3px",
  "white-space": "nowrap",
}

function BrandImage(props: { component: string; class?: string; ref?: ImgRef }) {
  return (
    <img
      ref={props.ref}
      data-component={props.component}
      src={LOGO_SRC}
      alt={BRAND_NAME}
      classList={extraClass(props.class)}
      style={containedMark}
      draggable={false}
    />
  )
}

export const Mark = (props: { class?: string }) => <BrandImage component="brand-mark" class={props.class} />

export const Splash = (props: Pick<ComponentProps<"img">, "ref" | "class">) => (
  <BrandImage component="brand-splash" class={props.class} ref={props.ref} />
)

export const Logo = (props: { class?: string }) => (
  <div
    data-component="logo"
    classList={extraClass(props.class)}
    style={{ display: "flex", gap: "12px", "align-items": "center" }}
  >
    <img
      src={LOGO_SRC}
      alt=""
      style={{ height: "100%", "max-height": "42px", "object-fit": "contain" }}
      draggable={false}
    />
    <span style={wordmarkStyle}>{BRAND_NAME.toUpperCase()}</span>
  </div>
)

function CustomerLogo(props: { url: LogoUrl; class?: string; fallback: JSX.Element }) {
  return (
    <Show when={props.url} fallback={props.fallback}>
      {(url) => (
        <img
          src={url()}
          alt="Enterprise logo"
          classList={extraClass(props.class)}
          style={{ "object-fit": "contain" }}
        />
      )}
    </Show>
  )
}

export function EnterpriseLogo(props: { logoUrl: LogoUrl; fallback: JSX.Element; class?: string }) {
  return <CustomerLogo url={props.logoUrl} class={props.class} fallback={props.fallback} />
}

export function EnterpriseSplash(props: { logoUrl: LogoUrl; class?: string; ref?: ImgRef }) {
  return (
    <CustomerLogo url={props.logoUrl} class={props.class} fallback={<Splash ref={props.ref} class={props.class} />} />
  )
}

export function EnterpriseMark(props: { logoUrl: LogoUrl; class?: string }) {
  return <CustomerLogo url={props.logoUrl} class={props.class} fallback={<Mark class={props.class} />} />
}
