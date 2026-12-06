export type HttpStatusAction = "sign_in" | "reload" | "home"

export type HttpStatusView = {
  readonly status: number
  readonly title: string
  readonly description: string
  readonly action: HttpStatusAction
}

export type NotFoundView = {
  readonly title: string
  readonly description: string
  readonly actionLabel: string
  readonly href: string
}

type StatusCopy = Omit<HttpStatusView, "status">

const CLIENT_FALLBACK: StatusCopy = {
  title: "Request not completed",
  description: "That request couldn't be completed. Go back and try again.",
  action: "home",
}

const SERVER_FALLBACK: StatusCopy = {
  title: "Something went wrong",
  description: "An unexpected error occurred. Try again, and contact your administrator if it keeps happening.",
  action: "reload",
}

const STATUS_COPY: Readonly<Record<number, StatusCopy>> = {
  400: {
    title: "Bad request",
    description: "That request couldn't be understood. Check what you entered and try again.",
    action: "home",
  },
  401: {
    title: "Sign in required",
    description: "You aren't signed in, or your session has ended. Sign in to continue.",
    action: "sign_in",
  },
  403: {
    title: "Access denied",
    description: "You don't have access to this. Ask your administrator if you think you should.",
    action: "home",
  },
  404: {
    title: "Not found",
    description: "What you're looking for doesn't exist or has moved.",
    action: "home",
  },
  405: {
    title: "Action not allowed",
    description: "That action isn't supported here.",
    action: "home",
  },
  409: {
    title: "Something changed",
    description: "This changed while you were working. Reload to get the latest version, then try again.",
    action: "reload",
  },
  413: {
    title: "Request too large",
    description: "What you sent is larger than allowed. Try again with less.",
    action: "home",
  },
  429: {
    title: "Too many requests",
    description: "You've made a lot of requests in a short time. Wait a moment, then try again.",
    action: "reload",
  },
  500: SERVER_FALLBACK,
  502: {
    title: "Service error",
    description: "A service Ellmgate relies on sent back an invalid response. Try again in a moment.",
    action: "reload",
  },
  503: {
    title: "Service unavailable",
    description: "Ellmgate is temporarily unavailable. Try again in a moment.",
    action: "reload",
  },
  504: {
    title: "Request timed out",
    description: "A service Ellmgate relies on took too long to answer. Try again in a moment.",
    action: "reload",
  },
}

function errorStatus(status: number): number {
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500
}

export function httpStatusView(rawStatus: number): HttpStatusView {
  const status = errorStatus(rawStatus)
  const copy = STATUS_COPY[status] ?? (status >= 500 ? SERVER_FALLBACK : CLIENT_FALLBACK)
  return { status, ...copy }
}

export function notFoundView(signedIn: boolean): NotFoundView {
  return {
    title: "Page not found",
    description: "The page you're looking for doesn't exist or has moved.",
    actionLabel: signedIn ? "Back to chat" : "Sign in",
    href: signedIn ? "/" : "/login",
  }
}
