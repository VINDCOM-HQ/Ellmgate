export const SELF_UPDATE_ENABLED =
  import.meta.env.PROD && typeof window !== "undefined" && window.__ELLMGATE__?.updaterEnabled === true
