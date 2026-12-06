type IndexedNotice = {
  directory?: string
  session?: string
  viewed: boolean
  type: string
}

export type NoticeBucket<T> = {
  all: Map<string, T[]>
  unseen: Map<string, T[]>
  unseenCount: Map<string, number>
  unseenHasError: Map<string, boolean>
}

function appendTo<T>(map: Map<string, T[]>, key: string, item: T) {
  map.set(key, [...(map.get(key) ?? []), item])
}

function bucketBy<T extends IndexedNotice>(
  list: readonly T[],
  keyOf: (item: T) => string | undefined,
): NoticeBucket<T> {
  const bucket: NoticeBucket<T> = {
    all: new Map(),
    unseen: new Map(),
    unseenCount: new Map(),
    unseenHasError: new Map(),
  }
  list.forEach((item) => {
    const key = keyOf(item)
    if (!key) return
    appendTo(bucket.all, key, item)
    if (item.viewed) return
    appendTo(bucket.unseen, key, item)
    bucket.unseenCount.set(key, (bucket.unseenCount.get(key) ?? 0) + 1)
    if (item.type === "error") bucket.unseenHasError.set(key, true)
  })
  return bucket
}

export function buildAlertIndex<T extends IndexedNotice>(list: T[]) {
  return {
    session: bucketBy(list, (item) => item.session),
    project: bucketBy(list, (item) => item.directory),
  }
}
