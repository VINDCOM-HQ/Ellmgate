export namespace CreatedOnce {
  export type Caller = { readonly tenantId: string; readonly userId: string }

  export type Options = { readonly secretFields?: readonly string[] }

  export type Run = (
    routeId: string,
    request: Request,
    caller: Caller,
    input: unknown,
    create: () => Promise<Response>,
    options?: Options,
  ) => Promise<Response>
}
