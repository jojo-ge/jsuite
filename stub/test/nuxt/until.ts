import { vi } from 'vitest'

/**
 * Waits until `check` stops throwing: a page has settled into what the case
 * expects. A request the page sends is answered in-process, but how long that
 * takes depends on the machine's load, so a spec waits for the state it reads
 * rather than for a fixed time. The limit is far above any settle, and short of
 * the nuxt project's test timeout (vitest.config.ts).
 */
export function until(check: () => void): Promise<void> {
  return vi.waitFor(check, { timeout: 10_000, interval: 10 })
}
