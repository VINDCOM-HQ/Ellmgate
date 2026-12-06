export class EnterpriseEditionRequired extends Error {
  constructor() {
    super("This feature requires the Enterprise edition of Ellmgate.")
    this.name = "EnterpriseEditionRequired"
  }
}

export function createSeam<T>(load: () => Promise<T>): () => Promise<T> {
  let cached: T | null = null
  let loading: Promise<T> | null = null
  return () => {
    if (cached) return Promise.resolve(cached)
    if (!loading) {
      loading = load()
        .then((mod) => {
          cached = mod
          return mod
        })
        .catch((error) => {
          loading = null
          if (error instanceof EnterpriseEditionRequired) throw error
          throw new EnterpriseEditionRequired()
        })
    }
    return loading
  }
}
