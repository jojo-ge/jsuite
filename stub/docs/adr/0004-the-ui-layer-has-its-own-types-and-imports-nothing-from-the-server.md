# The UI layer has its own types and imports nothing from the server

`layers/ui` is a base Nuxt layer: the app extends it (`extends: ['./layers/ui']`
in `nuxt.config.ts`). Its arrows point one way. **`layers/ui` imports neither
`~~/server` nor `~/composables`.** Every shape a component renders or emits is
a type the layer declares in its own vocabulary, in `layers/ui/app/utils/types.ts`
(`UINote`). The app's composables translate: a read maps the server's answer
into the layer's type (`toNote` in `app/composables/notes/types.ts`), and a
write maps the layer's input back into the request.
`app/composables/<domain>/` is the only place that imports both.

A component reaches behaviour in one of three ways:

1. props in and emits out, with the page wiring a domain composable to them
   (the default, as `UIAppNotesCard` does);
2. a composable's bundle of bindings, spread onto a prop-driven component;
3. a **port**: an `InjectionKey` the layer declares and an app plugin binds,
   for behaviour a component needs at a depth no page can wire. The port is
   the layer naming its own interface, so the arrow still points inward.

A fourth way is a new decision, not a precedent.

## Considered options

- **Import the server type when the twin is identical.** Rejected, and this is
  the suggestion this record exists to stop. A twin of an identical shape
  fails the depth test, but it is kept for the boundary: the layer compiles and
  renders with no server tree, and a word on screen is one rename away from
  the stored word. The tax is paid once per shape, with no case-by-case
  judgement about which shapes deserve a twin.
- **Map at the page.** Rejected. A page is one of many readers of a domain's
  data; mapping there copies the transform into each one.

## Consequences

- An ESLint rule scoped to `layers/ui/**` forbids both imports
  (`eslint.config.mjs`, held by `test/unit/eslint-bans.test.ts`).
- `test/unit/ui-layer.test.ts` holds the layer's shape: its components live
  under `App/`, and it imports nothing from the app.
- The mapper is tested once, against the real server shape; a component's
  spec builds its fixtures in the layer's vocabulary.
