// Collects a nuxt-project worker's garbage before a case once its heap passes a
// ceiling. The nuxt project passes `--expose-gc` to its workers for it.
//
// Without it, a worker's heap grows to about 1 GB in the specs that query the DOM
// most, though their live heap stays near 100 MB. Four full runs at once then
// need more than the VM has, and swap. Two things keep V8's own collector from
// that garbage:
//
// - V8 sizes a process's heap limit from the machine's memory: about 2 GB in a
//   9 GB VM. Under the limit it grows the heap and collects late.
// - happy-dom caches each query's result behind a WeakRef, and a cache hit reads
//   it. V8 keeps every WeakRef target read in the current job alive until the
//   job ends. A case is one long job, and its queries reach results from
//   earlier cases' trees, so a collection during a case frees almost nothing:
//   capped at 512 MB, a worker died of a heap OOM with 509 MB live.
//
// So the collection runs between cases, after one turn of the event loop, before
// the next case reads a WeakRef. It runs only past the ceiling: a forced GC
// before every case cost a full run about a third more wall time.
//
// The turn is node's own timer, not the global `setTimeout`, which a spec's
// `vi.useFakeTimers()` replaces.
import { setTimeout as nextTurn } from 'node:timers/promises'
import { getHeapStatistics } from 'node:v8'
import { beforeEach } from 'vitest'

/** Heap in use above which the next case starts with a full collection. */
export const HEAP_CEILING_BYTES = 256 * 1024 * 1024

const gc = (globalThis as { gc?: () => void }).gc

beforeEach(async () => {
  if (!gc || getHeapStatistics().used_heap_size < HEAP_CEILING_BYTES)
    return
  await nextTurn(0)
  gc()
})
