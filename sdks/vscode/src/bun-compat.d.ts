interface ImportMeta {
  dir: string
}

declare const EXTENSION_VERSION: string
declare const ELLMGATE_RELEASE_BUILD: boolean | undefined

declare module "bun:ffi" {
  export type Pointer = number
  export const FFIType: Record<string, number>
  export const dlopen: (
    path: string,
    symbols: Record<string, unknown>,
  ) => { symbols: Record<string, (...args: number[]) => number>; close(): void }
  export const ptr: (value: unknown) => Pointer
  export const read: Record<string, (...args: number[]) => number>
}
