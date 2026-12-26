// One URL query parameter as a writable ref, so a page's filter chips survive
// a reload and can be linked: a value outside `allowed` reads as the
// fallback, and setting the fallback takes the parameter out of the URL.
// Writes replace the history entry — a chip is not a page to go back to.
export function useQueryParam<T extends string>(name: string, allowed: readonly T[], fallback: T): WritableComputedRef<T> {
  const route = useRoute()
  const router = useRouter()
  return computed({
    get: () => {
      const v = route.query[name]
      return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
    },
    set: (v: T) => {
      const { [name]: _drop, ...rest } = route.query
      router.replace({ query: v === fallback ? rest : { ...rest, [name]: v }, hash: route.hash })
    },
  })
}
