const NOW_SECONDS = 1800000000
const MAX_AGE_SECONDS = 93600
const RESYNC_SECONDS = 90000
const CURSOR = "eyJ0IjoiMjAyNy0wMS0xNVQwNzowNTowMC4wMDBaIn0"

const at = (seconds) => new Date(seconds * 1000).toISOString()

function query(fields) {
  return Object.entries(fields)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&")
}

function feedSince(write) {
  const resync = at(NOW_SECONDS - RESYNC_SECONDS)
  write("user-key-revocation-feed-v2-since.json", {
    description:
      "Revocation feed `since` queries evaluated at nowSeconds. `since` is an RFC 3339 UTC instant within the last maxAgeSeconds, never in the future and never together with a cursor. The feed has no version parameter. The gateway resyncs from nowSeconds - resyncSeconds.",
    nowSeconds: NOW_SECONDS,
    maxAgeSeconds: MAX_AGE_SECONDS,
    resyncSeconds: RESYNC_SECONDS,
    resyncSince: resync,
    valid: [
      { name: "gateway resync window", query: query({ since: resync, limit: "500" }) },
      { name: "oldest accepted instant", query: query({ since: at(NOW_SECONDS - MAX_AGE_SECONDS) }) },
      { name: "now", query: query({ since: at(NOW_SECONDS) }) },
      { name: "whole seconds", query: query({ since: "2027-01-15T06:00:00Z" }) },
    ],
    invalid: [
      { name: "older than the maximum age", query: query({ since: at(NOW_SECONDS - MAX_AGE_SECONDS - 1) }) },
      { name: "in the future", query: query({ since: at(NOW_SECONDS + 1) }) },
      { name: "together with a cursor", query: query({ since: resync, cursor: CURSOR }) },
      { name: "with a version parameter", query: query({ v: "2", since: resync }) },
      { name: "not a timestamp", query: query({ since: "yesterday" }) },
      { name: "unix seconds", query: query({ since: String(NOW_SECONDS - RESYNC_SECONDS) }) },
      { name: "offset instead of Z", query: query({ since: "2027-01-15T16:00:00+10:00" }) },
      { name: "empty", query: query({ since: "" }) },
      { name: "impossible date", query: query({ since: "2027-02-30T06:00:00Z" }) },
    ],
  })
}

export function run(write) {
  feedSince(write)
}
