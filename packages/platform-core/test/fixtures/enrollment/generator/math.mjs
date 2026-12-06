import crypto from "node:crypto"

export const b64u = (buf) => Buffer.from(buf).toString("base64url")
export const sha256 = (data) => crypto.createHash("sha256").update(data).digest()
export const hmacSha256 = (key, data) => crypto.createHmac("sha256", key).update(data).digest()
export const range = (start, length) => Buffer.from(Array.from({ length }, (_, i) => start + i))
export const join = (fields) => {
  if (fields.some((field) => field.includes("\n"))) throw new Error("LF in field")
  return fields.join("\n")
}
export const without = (object, key) => {
  const { [key]: _dropped, ...rest } = object
  return rest
}
export const toBig = (buf) => BigInt("0x" + (Buffer.from(buf).toString("hex") || "0"))
export const toBuf32 = (n) => Buffer.from(n.toString(16).padStart(64, "0"), "hex")

export function mod(a, m) {
  const r = a % m
  return r < 0n ? r + m : r
}
export function inverse(a, m) {
  let [oldR, r] = [mod(a, m), m]
  let [oldS, s] = [1n, 0n]
  while (r !== 0n) {
    const q = oldR / r
    ;[oldR, r] = [r, oldR - q * r]
    ;[oldS, s] = [s, oldS - q * s]
  }
  if (oldR !== 1n) throw new Error("not invertible")
  return mod(oldS, m)
}
export function power(base, exponent, m) {
  let result = 1n
  let b = mod(base, m)
  let e = exponent
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m
    b = (b * b) % m
    e >>= 1n
  }
  return result
}

export const P256 = {
  p: BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff"),
  n: BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551"),
  b: BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b"),
  g: [
    BigInt("0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"),
    BigInt("0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5"),
  ],
}
export function ecAdd(a, b) {
  const { p } = P256
  if (a === null) return b
  if (b === null) return a
  if (a[0] === b[0] && mod(a[1] + b[1], p) === 0n) return null
  const slope =
    a[0] === b[0] && a[1] === b[1]
      ? mod((3n * a[0] * a[0] - 3n) * inverse(2n * a[1], p), p)
      : mod((b[1] - a[1]) * inverse(b[0] - a[0], p), p)
  const x = mod(slope * slope - a[0] - b[0], p)
  return [x, mod(slope * (a[0] - x) - a[1], p)]
}
export function ecMul(k, point) {
  let result = null
  let addend = point
  let e = k
  while (e > 0n) {
    if (e & 1n) result = ecAdd(result, addend)
    addend = ecAdd(addend, addend)
    e >>= 1n
  }
  return result
}
export function rfc6979(x, digest) {
  const { n } = P256
  const xo = toBuf32(x)
  const ho = toBuf32(mod(toBig(digest), n))
  let v = Buffer.alloc(32, 1)
  let k = Buffer.alloc(32, 0)
  k = hmacSha256(k, Buffer.concat([v, Buffer.from([0]), xo, ho]))
  v = hmacSha256(k, v)
  k = hmacSha256(k, Buffer.concat([v, Buffer.from([1]), xo, ho]))
  v = hmacSha256(k, v)
  for (;;) {
    v = hmacSha256(k, v)
    const candidate = toBig(v)
    if (candidate >= 1n && candidate < n) return candidate
    k = hmacSha256(k, Buffer.concat([v, Buffer.from([0])]))
    v = hmacSha256(k, v)
  }
}
export function ecdsaSign(x, message) {
  const { n, g } = P256
  const digest = sha256(Buffer.from(message))
  const k = rfc6979(x, digest)
  const r = mod(ecMul(k, g)[0], n)
  const s = mod(inverse(k, n) * (toBig(digest) + r * x), n)
  if (r === 0n || s === 0n) throw new Error("degenerate signature")
  return { r, s }
}
export function der(r, s) {
  const integer = (value) => {
    let bytes = Buffer.from(value.toString(16).padStart(64, "0"), "hex")
    while (bytes.length > 1 && bytes[0] === 0 && bytes[1] < 0x80) bytes = bytes.subarray(1)
    if (bytes[0] >= 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes])
    return Buffer.concat([Buffer.from([0x02, bytes.length]), bytes])
  }
  const body = Buffer.concat([integer(r), integer(s)])
  return Buffer.concat([Buffer.from([0x30, body.length]), body])
}
export function ecdsaVerify(point, message, signature) {
  const { n, g } = P256
  const raw = Buffer.from(signature, "base64url")
  if (raw.length !== 64) return false
  const r = toBig(raw.subarray(0, 32))
  const s = toBig(raw.subarray(32))
  if (r < 1n || r >= n || s < 1n || s >= n) return false
  const w = inverse(s, n)
  const e = toBig(sha256(Buffer.from(message)))
  const sum = ecAdd(ecMul(mod(e * w, n), g), ecMul(mod(r * w, n), point))
  return sum !== null && mod(sum[0], n) === r
}

export const rfcCheck = ecdsaSign(
  BigInt("0xc9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721"),
  "sample",
)
if (
  rfcCheck.r !== BigInt("0xefd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716") ||
  rfcCheck.s !== BigInt("0xf7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8")
) {
  throw new Error("RFC 6979 A.2.5 self-check failed")
}

export function p256Key(d) {
  const x = toBig(d)
  const point = ecMul(x, P256.g)
  const jwk = { kty: "EC", crv: "P-256", x: b64u(toBuf32(point[0])), y: b64u(toBuf32(point[1])) }
  return {
    jwk,
    point,
    dHex: d.toString("hex"),
    sign: (message) => {
      const { r, s } = ecdsaSign(x, message)
      return b64u(Buffer.concat([toBuf32(r), toBuf32(s)]))
    },
    signDer: (message) => {
      const { r, s } = ecdsaSign(x, message)
      return b64u(der(r, s))
    },
    verify: (message, signature) => ecdsaVerify(point, message, signature),
  }
}
export const ecThumbprintInput = (jwk) => `{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`
export const ecThumbprint = (jwk) => b64u(sha256(ecThumbprintInput(jwk)))
export function highS(signature) {
  const raw = Buffer.from(signature, "base64url")
  return b64u(Buffer.concat([raw.subarray(0, 32), toBuf32(P256.n - toBig(raw.subarray(32)))]))
}
export function lowS(signature) {
  const s = toBig(Buffer.from(signature, "base64url").subarray(32))
  return s > P256.n / 2n ? highS(signature) : signature
}

export const ED = { p: 2n ** 255n - 19n }
ED.d = mod(-121665n * inverse(121666n, ED.p), ED.p)
ED.sqrtM1 = power(2n, (ED.p - 1n) / 4n, ED.p)
export function edDecode(bytes) {
  const raw = Buffer.from(bytes)
  const sign = raw[31] >> 7
  raw[31] &= 0x7f
  const y = toBig(Buffer.from(raw).reverse())
  if (y >= ED.p) return { canonical: false }
  const { p, d } = ED
  const u = mod(y * y - 1n, p)
  const v = mod(d * y * y + 1n, p)
  const x2 = mod(u * inverse(v, p), p)
  let x = power(x2, (p + 3n) / 8n, p)
  if (mod(x * x - x2, p) !== 0n) x = mod(x * ED.sqrtM1, p)
  if (mod(x * x - x2, p) !== 0n) return { canonical: true, onCurve: false }
  if (x === 0n && sign === 1) return { canonical: true, onCurve: false }
  if (Number(x & 1n) !== sign) x = mod(-x, p)
  return { canonical: true, onCurve: true, point: [x, y] }
}
export function edAdd(a, b) {
  const { p, d } = ED
  const t = mod(d * a[0] * b[0] * a[1] * b[1], p)
  return [
    mod((a[0] * b[1] + b[0] * a[1]) * inverse(1n + t, p), p),
    mod((a[1] * b[1] + a[0] * b[0]) * inverse(1n - t, p), p),
  ]
}
export function edAcceptable(bytes) {
  const decoded = edDecode(bytes)
  if (!decoded.canonical || !decoded.onCurve) return false
  let q = decoded.point
  for (let i = 0; i < 3; i++) q = edAdd(q, q)
  return !(q[0] === 0n && q[1] === 1n)
}
export function edEncodeY(y, sign = 0) {
  const raw = Buffer.from(y.toString(16).padStart(64, "0"), "hex").reverse()
  raw[31] |= sign << 7
  return raw
}
