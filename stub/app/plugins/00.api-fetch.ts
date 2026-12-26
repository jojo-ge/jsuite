import { installApiFetch } from '~/utils/api-fetch'

export default defineNuxtPlugin({
  name: 'api-fetch',
  enforce: 'pre',
  setup() {
    // Build the api instance and install it for `apiFetch`, the one way app
    // code calls the API (ADR-0015). The global fetch is read, never
    // replaced, and nothing is provided. A dev-HMR re-run of this setup builds
    // a fresh instance on the same unwrapped global, so one layer remains.
    installApiFetch()
  },
})
