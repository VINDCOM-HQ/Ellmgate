import { dlopen, FFIType, ptr, read, type Pointer } from "bun:ffi"

const CRED_TYPE_GENERIC = 1
const CRED_PERSIST_LOCAL_MACHINE = 2
const ERROR_NOT_FOUND = 1168

const CREDENTIALW_SIZE = 80

const OFFSET_FLAGS = 0
const OFFSET_TYPE = 4
const OFFSET_TARGET_NAME = 8
const OFFSET_COMMENT = 16
const OFFSET_LAST_WRITTEN = 24
const OFFSET_BLOB_SIZE = 32
const OFFSET_BLOB = 40
const OFFSET_PERSIST = 48
const OFFSET_ATTRIBUTE_COUNT = 52
const OFFSET_ATTRIBUTES = 56
const OFFSET_TARGET_ALIAS = 64
const OFFSET_USER_NAME = 72

const advapi32 = dlopen("advapi32.dll", {
  CredWriteW: {
    args: [FFIType.ptr, FFIType.u32],
    returns: FFIType.i32,
  },
  CredReadW: {
    args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr],
    returns: FFIType.i32,
  },
  CredDeleteW: {
    args: [FFIType.ptr, FFIType.u32, FFIType.u32],
    returns: FFIType.i32,
  },
  CredFree: {
    args: [FFIType.ptr],
    returns: FFIType.void,
  },
})

const kernel32 = dlopen("kernel32.dll", {
  GetLastError: {
    args: [],
    returns: FFIType.u32,
  },
})

function toWideString(s: string): Buffer {
  const encoded = Buffer.from(s, "utf16le")
  const buf = Buffer.alloc(encoded.length + 2)
  encoded.copy(buf)
  return buf
}

function writePtr(buf: Buffer, offset: number, value: number): void {
  buf.writeUInt32LE(value >>> 0, offset)
  buf.writeUInt32LE(Math.floor(value / 0x100000000) >>> 0, offset + 4)
}

function readPtrAt(address: number, offset: number): number {
  const p = address as unknown as Pointer
  const lo = read.u32(p, offset)
  const hi = read.u32(p, offset + 4)
  return lo + hi * 0x100000000
}

const USERNAME = "Ellmgate"

export function credWrite(target: string, data: Uint8Array): void {
  const targetWide = toWideString(target)
  const usernameWide = toWideString(USERNAME)

  const cred = Buffer.alloc(CREDENTIALW_SIZE)
  cred.writeUInt32LE(0, OFFSET_FLAGS)
  cred.writeUInt32LE(CRED_TYPE_GENERIC, OFFSET_TYPE)
  writePtr(cred, OFFSET_TARGET_NAME, ptr(targetWide))
  writePtr(cred, OFFSET_COMMENT, 0)
  cred.writeUInt32LE(0, OFFSET_LAST_WRITTEN)
  cred.writeUInt32LE(0, OFFSET_LAST_WRITTEN + 4)
  cred.writeUInt32LE(data.length, OFFSET_BLOB_SIZE)
  writePtr(cred, OFFSET_BLOB, data.length > 0 ? ptr(data) : 0)
  cred.writeUInt32LE(CRED_PERSIST_LOCAL_MACHINE, OFFSET_PERSIST)
  cred.writeUInt32LE(0, OFFSET_ATTRIBUTE_COUNT)
  writePtr(cred, OFFSET_ATTRIBUTES, 0)
  writePtr(cred, OFFSET_TARGET_ALIAS, 0)
  writePtr(cred, OFFSET_USER_NAME, ptr(usernameWide))

  const result = advapi32.symbols.CredWriteW(ptr(cred), 0)
  if (result === 0) {
    const err = kernel32.symbols.GetLastError()
    throw new Error(`CredWriteW failed (error ${err})`)
  }
}

export function credRead(target: string): Uint8Array | null {
  const targetWide = toWideString(target)

  const outPtr = Buffer.alloc(8)

  const result = advapi32.symbols.CredReadW(ptr(targetWide), CRED_TYPE_GENERIC, 0, ptr(outPtr))
  if (result === 0) {
    const err = kernel32.symbols.GetLastError()
    if (err === ERROR_NOT_FOUND) return null
    throw new Error(`CredReadW failed (error ${err})`)
  }

  const credAddr = readPtrAt(ptr(outPtr), 0)
  try {
    const credPtr = credAddr as unknown as Pointer
    const blobSize = read.u32(credPtr, OFFSET_BLOB_SIZE)
    if (blobSize === 0) return new Uint8Array(0)

    const blobAddr = readPtrAt(credAddr, OFFSET_BLOB)
    if (blobAddr === 0) return new Uint8Array(0)

    const blobPtr = blobAddr as unknown as Pointer
    const blob = new Uint8Array(blobSize)
    for (let i = 0; i < blobSize; i++) {
      blob[i] = read.u8(blobPtr, i)
    }
    return blob
  } finally {
    advapi32.symbols.CredFree(credAddr as unknown as Pointer)
  }
}

export function credDelete(target: string): void {
  const targetWide = toWideString(target)

  const result = advapi32.symbols.CredDeleteW(ptr(targetWide), CRED_TYPE_GENERIC, 0)
  if (result === 0) {
    const err = kernel32.symbols.GetLastError()
    if (err === ERROR_NOT_FOUND) return
    throw new Error(`CredDeleteW failed (error ${err})`)
  }
}
