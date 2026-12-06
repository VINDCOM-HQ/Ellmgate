const toUrlAlphabet = (char: string) => (char === "+" ? "-" : "_")
const toStandardAlphabet = (char: string) => (char === "-" ? "+" : "/")

function latin1FromUtf8(text: string): string {
  return Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join("")
}

function utf8FromLatin1(latin1: string): string {
  return new TextDecoder().decode(Uint8Array.from(latin1, (char) => char.charCodeAt(0)))
}

export function toBase64Url(text: string): string {
  return btoa(latin1FromUtf8(text)).replace(/[+/]/g, toUrlAlphabet).replace(/=+$/, "")
}

export function fromBase64Url(encoded: string): string {
  return utf8FromLatin1(atob(encoded.replace(/[-_]/g, toStandardAlphabet)))
}
