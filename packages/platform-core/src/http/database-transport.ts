import { developmentTransport, type TransportEnvironment } from "./transport-policy"
import { X509Certificate } from "node:crypto"
import { readFileSync } from "node:fs"
import { isIP } from "node:net"
import { checkServerIdentity, type ConnectionOptions } from "node:tls"

export function postgresTlsOptions(
  databaseUrl: string,
  caFile = process.env.POSTGRES_TLS_CA_FILE,
  env: TransportEnvironment = process.env,
): {
  ssl?: ConnectionOptions
} {
  if (!caFile && developmentTransport(env)) return {}

  let url: URL
  try {
    url = new URL(databaseUrl)
  } catch {
    throw new Error("POSTGRES_TLS_CA_FILE requires a PostgreSQL URL with a server hostname.")
  }
  if (!/^postgres(?:ql)?:$/.test(url.protocol) || !url.hostname || /[,%]/.test(url.hostname)) {
    throw new Error("POSTGRES_TLS_CA_FILE requires a PostgreSQL URL with a single server hostname.")
  }
  const modes = url.searchParams.getAll("sslmode")
  if (url.searchParams.has("ssl") || modes.length > 1 || (modes.length === 1 && modes[0] !== "verify-full")) {
    throw new Error("PostgreSQL TLS requires sslmode=verify-full when a connection mode is specified.")
  }
  if (["sslrootcert", "ssl-root-cert", "ssl-ca"].some((name) => url.searchParams.has(name))) {
    throw new Error("Configure the Console database CA with POSTGRES_TLS_CA_FILE, not in the PostgreSQL URL.")
  }

  let ca: Buffer | undefined
  if (caFile) {
    try {
      ca = readFileSync(caFile)
      new X509Certificate(ca)
    } catch {
      throw new Error("POSTGRES_TLS_CA_FILE must point to a readable PEM certificate bundle.")
    }
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "")
  return {
    ssl: {
      ca,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      servername: isIP(hostname) ? undefined : hostname,
      checkServerIdentity: (_hostname, certificate) => checkServerIdentity(hostname, certificate),
    },
  }
}

export function redisUrlSatisfiesTlsRequirement(args: {
  redisUrl: string
  secureCookies?: string
  requireRedisTls?: string
  environment?: TransportEnvironment
}): boolean {
  if (developmentTransport(args.environment ?? {})) return true
  try {
    const url = new URL(args.redisUrl)
    return url.protocol === "rediss:" && url.hostname !== ""
  } catch {
    return false
  }
}

export function requireRedisTransport(redisUrl: string, env: NodeJS.ProcessEnv): void {
  if (
    !redisUrlSatisfiesTlsRequirement({
      redisUrl,
      environment: env,
      secureCookies: env.SECURE_COOKIES,
      requireRedisTls: env.REQUIRE_REDIS_TLS,
    })
  ) {
    throw new Error("Redis transport requires a rediss:// URL outside explicit development mode.")
  }
}

export function redisTlsOptions(
  redisUrl: string,
  caFile = process.env.REDIS_TLS_CA_FILE,
  env: TransportEnvironment = process.env,
): { tls?: ConnectionOptions } {
  const scoped = caFile !== undefined && caFile !== ""
  if (!scoped && !/^rediss:/i.test(redisUrl) && developmentTransport(env)) return {}

  let url: URL
  try {
    url = new URL(redisUrl)
  } catch {
    throw new Error("REDIS_TLS_CA_FILE requires a rediss:// URL with a server hostname.")
  }
  if (url.protocol !== "rediss:" || !url.hostname) {
    throw new Error("Redis TLS requires a rediss:// URL with a server hostname.")
  }
  if (url.searchParams.has("tls")) {
    throw new Error("Redis TLS options must not be supplied in REDIS_URL.")
  }
  if (scoped && (url.search || url.hash)) {
    throw new Error("REDIS_TLS_CA_FILE requires a rediss:// URL with a server hostname and no query or fragment.")
  }

  let ca: Buffer | undefined
  if (scoped) {
    try {
      ca = readFileSync(caFile)
      new X509Certificate(ca)
    } catch {
      throw new Error("REDIS_TLS_CA_FILE must point to a readable PEM certificate bundle.")
    }
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "")
  return {
    tls: {
      ca,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      servername: isIP(hostname) ? undefined : hostname,
      checkServerIdentity: (_hostname, certificate) => checkServerIdentity(hostname, certificate),
    },
  }
}
