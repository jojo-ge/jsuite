// The UI layer: components and the vocabulary they speak, and nothing from
// the server or the app's data composables (ADR-0004). The app extends it
// (`extends` in the root nuxt.config.ts).
//
// `App/` holds the app's own components, named by their path with a `UIApp`
// prefix (`App/Notes/Card/UIAppNotesCard.vue`). There is no component library
// and no `Core/` of primitives: an app that wants one adds it.
export default defineNuxtConfig({
  components: [
    { path: './components/App', pathPrefix: false },
  ],
})
