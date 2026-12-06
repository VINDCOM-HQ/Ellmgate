import { X509Certificate } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { childEnv, run } from "../stack/processes"

export type FakeTls = { readonly dir: string; readonly ca: string; readonly cert: string; readonly key: string }

export const RENEW_BEFORE_MS = 3 * 24 * 60 * 60 * 1000

export function needsRenewal(validTo: Date, now: Date): boolean {
  return Number.isNaN(validTo.getTime()) || validTo.getTime() - now.getTime() < RENEW_BEFORE_MS
}

function certificateExpiry(path: string): Date {
  try {
    return new Date(new X509Certificate(readFileSync(path)).validTo)
  } catch {
    return new Date(Number.NaN)
  }
}

const DAYS = "30"

const WINDOWS_OPENSSL = [
  "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
  "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
]

export function tlsPaths(stateDir: string): FakeTls {
  const dir = join(stateDir, "tls")
  return { dir, ca: join(dir, "ca.pem"), cert: join(dir, "fake.pem"), key: join(dir, "fake.key") }
}

export function opensslCommand(
  platform: NodeJS.Platform,
  which: (name: string) => string | null,
  exists: (path: string) => boolean,
): string {
  const found = which("openssl")
  if (found !== null) return found
  const fallback = platform === "win32" ? WINDOWS_OPENSSL.find(exists) : undefined
  if (fallback !== undefined) return fallback
  throw new Error("the fake MCP server needs openssl on PATH to make its throwaway TLS certificate")
}

export const LEAF_EXTENSIONS = [
  "subjectAltName=IP:127.0.0.1,DNS:localhost",
  "basicConstraints=critical,CA:FALSE",
  "keyUsage=critical,digitalSignature",
  "extendedKeyUsage=serverAuth",
].join("\n")

export function certificateSteps(tls: FakeTls): readonly (readonly string[])[] {
  const caKey = join(tls.dir, "ca.key")
  const csr = join(tls.dir, "fake.csr")
  const ext = join(tls.dir, "fake.ext")
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"]
  return [
    [
      "req",
      "-x509",
      ...ec,
      "-keyout",
      caKey,
      "-out",
      tls.ca,
      "-days",
      DAYS,
      "-subj",
      "/CN=Ellmgate conformance fake CA",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign",
    ],
    ["req", ...ec, "-keyout", tls.key, "-out", csr, "-subj", "/CN=127.0.0.1"],
    [
      "x509",
      "-req",
      "-in",
      csr,
      "-CA",
      tls.ca,
      "-CAkey",
      caKey,
      "-CAcreateserial",
      "-out",
      tls.cert,
      "-days",
      DAYS,
      "-extfile",
      ext,
    ],
  ]
}

export function ensureFakeTls(stateDir: string, now: Date = new Date()): FakeTls & { readonly renewed: boolean } {
  const tls = tlsPaths(stateDir)
  const present = [tls.ca, tls.cert, tls.key].every((path) => existsSync(path))
  const current =
    present && !needsRenewal(certificateExpiry(tls.cert), now) && !needsRenewal(certificateExpiry(tls.ca), now)
  if (current) return { ...tls, renewed: false }
  mkdirSync(tls.dir, { recursive: true })
  writeFileSync(join(tls.dir, "fake.ext"), `${LEAF_EXTENSIONS}\n`)
  const openssl = opensslCommand(process.platform, (name) => Bun.which(name), existsSync)
  const env = childEnv({ MSYS_NO_PATHCONV: "1", MSYS2_ARG_CONV_EXCL: "*" })
  for (const step of certificateSteps(tls)) {
    const result = run([openssl, ...step], tls.dir, env)
    if (!result.ok) throw new Error(`making the fake TLS certificate failed: ${result.output.slice(-600)}`)
  }
  return { ...tls, renewed: true }
}
