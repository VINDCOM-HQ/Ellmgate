import { fetch } from "undici"

export function fetchEngine(url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) {
  const development =
    !(typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) &&
    process.env.ELLMGATE_ENV === "development" &&
    process.env.NODE_ENV !== "production"
  if (!development && process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    return Promise.reject(new Error("Engine TLS certificate verification cannot be disabled outside development."))
  }
  return fetch(url, { ...init, redirect: "error" })
}
