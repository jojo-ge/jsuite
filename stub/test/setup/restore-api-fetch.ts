// Puts the plugin's api instance back after every nuxt-project test, so a
// `stubApiFetch` (test/nuxt/stub-api-fetch.ts) never leaks into the next test.
import { afterEach } from 'vitest'
import { restoreApiFetch } from '../nuxt/stub-api-fetch'

afterEach(() => {
  restoreApiFetch()
})
