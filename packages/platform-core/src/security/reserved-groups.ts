export namespace ReservedGroups {
  export const LOCAL_ADMIN_GROUP = "local_admin_group"

  export const ALL: readonly string[] = [LOCAL_ADMIN_GROUP]

  const IGNORABLE_CODE_POINTS = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\s]/gu

  function comparable(group: string): string {
    return group.normalize("NFKC").replace(IGNORABLE_CODE_POINTS, "").toLowerCase()
  }

  const RESERVED_COMPARABLE: ReadonlySet<string> = new Set(ALL.map(comparable))

  export function isReserved(group: string): boolean {
    return RESERVED_COMPARABLE.has(comparable(group))
  }

  export function withoutReserved(groups: readonly unknown[] | null | undefined): string[] {
    return (groups ?? []).filter((group): group is string => typeof group === "string" && !isReserved(group))
  }

  export function forSubject(input: {
    readonly isOwner: boolean | null | undefined
    readonly externalGroups: readonly unknown[] | null | undefined
  }): string[] {
    return [...(input.isOwner === true ? [LOCAL_ADMIN_GROUP] : []), ...withoutReserved(input.externalGroups)]
  }
}
