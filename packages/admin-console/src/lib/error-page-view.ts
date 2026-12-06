export type ErrorPageAction =
  | { readonly kind: "link"; readonly label: string; readonly href: string }
  | { readonly kind: "reload"; readonly label: string }

export type ErrorPageIcon = "not_found" | "sign_in" | "forbidden" | "wait" | "server" | "request"

export interface ErrorPageView {
  readonly status: number
  readonly title: string
  readonly message: string
  readonly icon: ErrorPageIcon
  readonly primary: ErrorPageAction
  readonly secondary: ErrorPageAction | null
  readonly showReference: boolean
}

type Destination = "home" | "sign_in" | "retry"

interface StatusCopy {
  readonly title: string
  readonly message: string
  readonly icon: ErrorPageIcon
  readonly destination: Destination
}

const DASHBOARD: ErrorPageAction = { kind: "link", label: "Back to Dashboard", href: "/" }
const SIGN_IN: ErrorPageAction = { kind: "link", label: "Sign in", href: "/login" }
const RETRY: ErrorPageAction = { kind: "reload", label: "Try again" }

const CLIENT_FALLBACK: StatusCopy = {
  title: "Request not completed",
  message: "The console couldn't complete that request. Go back and try again.",
  icon: "request",
  destination: "home",
}

const SERVER_FALLBACK: StatusCopy = {
  title: "Something went wrong",
  message: "An unexpected error occurred. Try again, and contact your administrator if it keeps happening.",
  icon: "server",
  destination: "retry",
}

const STATUS_COPY: Readonly<Record<number, StatusCopy>> = {
  400: {
    title: "Bad request",
    message: "The console couldn't understand that request. Check what you entered and try again.",
    icon: "request",
    destination: "home",
  },
  401: {
    title: "Sign in required",
    message: "You aren't signed in, or your session has ended. Sign in to continue.",
    icon: "sign_in",
    destination: "sign_in",
  },
  403: {
    title: "Access denied",
    message: "You don't have access to this page. Ask your administrator if you think you should.",
    icon: "forbidden",
    destination: "home",
  },
  404: {
    title: "Page not found",
    message: "The page you're looking for doesn't exist or has moved.",
    icon: "not_found",
    destination: "home",
  },
  405: {
    title: "Action not allowed",
    message: "This page doesn't support that action.",
    icon: "request",
    destination: "home",
  },
  409: {
    title: "Something changed",
    message: "This changed while you were working. Reload to get the latest version, then try again.",
    icon: "request",
    destination: "retry",
  },
  413: {
    title: "Request too large",
    message: "What you sent is larger than the console accepts. Try again with less.",
    icon: "request",
    destination: "home",
  },
  429: {
    title: "Too many requests",
    message: "You've made a lot of requests in a short time. Wait a moment, then try again.",
    icon: "wait",
    destination: "retry",
  },
  500: SERVER_FALLBACK,
  502: {
    title: "Service error",
    message: "A service the console relies on sent back an invalid response. Try again in a moment.",
    icon: "server",
    destination: "retry",
  },
  503: {
    title: "Service unavailable",
    message: "The console is temporarily unavailable. Try again in a moment.",
    icon: "wait",
    destination: "retry",
  },
  504: {
    title: "Request timed out",
    message: "A service the console relies on took too long to answer. Try again in a moment.",
    icon: "server",
    destination: "retry",
  },
}

const NO_REFERENCE: ReadonlySet<number> = new Set([401, 404])

function errorStatus(status: number): number {
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500
}

function copyFor(status: number): StatusCopy {
  return STATUS_COPY[status] ?? (status >= 500 ? SERVER_FALLBACK : CLIENT_FALLBACK)
}

function actionsFor(
  destination: Destination,
  signedIn: boolean,
): { primary: ErrorPageAction; secondary: ErrorPageAction | null } {
  const home = signedIn ? DASHBOARD : SIGN_IN
  if (destination === "sign_in") return { primary: SIGN_IN, secondary: null }
  if (destination === "retry") return { primary: RETRY, secondary: home }
  return { primary: home, secondary: null }
}

export function errorPageView(rawStatus: number, signedIn: boolean): ErrorPageView {
  const status = errorStatus(rawStatus)
  const copy = copyFor(status)
  return {
    status,
    title: copy.title,
    message: copy.message,
    icon: copy.icon,
    ...actionsFor(copy.destination, signedIn),
    showReference: !NO_REFERENCE.has(status),
  }
}
