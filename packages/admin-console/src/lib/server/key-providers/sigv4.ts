function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("")
}

function toBuf(data: string): ArrayBuffer {
  const u8 = new TextEncoder().encode(data)
  const buf = new ArrayBuffer(u8.byteLength)
  new Uint8Array(buf).set(u8)
  return buf
}

async function sha256Hex(data: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", toBuf(data)))
}

async function hmac(key: ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return crypto.subtle.sign("HMAC", k, toBuf(data))
}

export async function deriveSigningKey(
  secretKey: string,
  dateStamp: string,
  region: string,
  service: string,
): Promise<ArrayBuffer> {
  let key = toBuf(`AWS4${secretKey}`)
  key = await hmac(key, dateStamp)
  key = await hmac(key, region)
  key = await hmac(key, service)
  key = await hmac(key, "aws4_request")
  return key
}

export interface SigV4Input {
  region: string
  service: string
  accessKeyId: string
  secretAccessKey: string
  host: string
  target: string
  body: string
  now: Date
}

export async function signedHeaders(input: SigV4Input): Promise<Record<string, string>> {
  const amzDate = input.now.toISOString().replace(/[:-]|\.\d{3}/g, "")
  const dateStamp = amzDate.slice(0, 8)
  const contentType = "application/x-amz-json-1.1"

  const canonicalHeaders =
    `content-type:${contentType}\n` +
    `host:${input.host}\n` +
    `x-amz-date:${amzDate}\n` +
    `x-amz-target:${input.target}\n`
  const signedHeaderList = "content-type;host;x-amz-date;x-amz-target"
  const payloadHash = await sha256Hex(input.body)

  const canonicalRequest = ["POST", "/", "", canonicalHeaders, signedHeaderList, payloadHash].join("\n")
  const scope = `${dateStamp}/${input.region}/${input.service}/aws4_request`
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n")

  const signingKey = await deriveSigningKey(input.secretAccessKey, dateStamp, input.region, input.service)
  const signature = hex(await hmac(signingKey, stringToSign))

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaderList}, Signature=${signature}`

  return {
    "content-type": contentType,
    host: input.host,
    "x-amz-date": amzDate,
    "x-amz-target": input.target,
    authorization,
  }
}
