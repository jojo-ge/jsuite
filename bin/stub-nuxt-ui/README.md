# The Nuxt UI option

`jsuite stub new --nuxt-ui`, or a yes to "Add Nuxt UI?", makes the app in its
Nuxt UI shape. This folder holds what that shape is. The files here belong to
the wizard (`bin/stub.mjs`, `bin/lib/stub.mjs`), and that is why they are not
under `stub/`: `stub/` holds only what goes into every app (DOC-305).

The option adds three things: the module, its config and its CSS import
(DOC-300). The example pages, the guards and the tests are the same in both
shapes. The option is installed, but no app code uses it yet.

| File | What it is |
| --- | --- |
| `option.json` | The changes: `dependencies` adds `@nuxt/ui` to the stub's `package.json`, and `lines` names each line it changes in the stub's other files |
| `pnpm-lock.yaml` | The second committed lockfile. A Nuxt UI app is copied with this file in place of the stub's lockfile, and installs from it with `--frozen-lockfile`. No `pnpm add` runs when an app is made |
| `refresh-lockfile.mjs` | Rewrites `pnpm-lock.yaml` from the stub as it is now |

## Marked lines, not whole files

This was settled in TICK-1686. The option changes marked lines in the stub's
own files. It ships no copy of those files.

- A mark is a line the stub already has, written whole with its indent. The
  option puts lines after it, or takes it out. The stub carries no comment
  of the option's, so an app made without Nuxt UI holds nothing of it.
- The wizard checks the option before its first write. It refuses with one
  line when a mark is missing from the stub, or appears twice. A stub file
  can then change freely, and the Nuxt UI shape still gets every change.
- A whole file kept here would miss each later change to its stub
  counterpart, with nothing to tell.
- `package.json` takes no lines. `@nuxt/ui` goes into `dependencies` in its
  place in the names' order, and every other byte stays as the stub has it.

The changes, in `option.json`:

- **The module:** `@nuxt/ui` in `package.json`, and `'@nuxt/ui',` in
  `nuxt.config.ts`'s `modules`.
- **Its config:** the stub's own Tailwind Vite plugin comes out of
  `nuxt.config.ts`, with its import. The Nuxt UI module registers the plugin
  itself, and two plugins would run Tailwind twice. `@tailwindcss/vite`
  stays in `package.json` unused, so the lockfiles keep one list of the
  stub's own dependencies.
- **Its CSS import:** `@import "@nuxt/ui";` after `@import "tailwindcss";` in
  `layers/ui/app/assets/main.css`, as Nuxt UI's install guide puts it.

The option leaves out `<UApp>` around `app.vue`'s page. Nuxt UI needs that
wrapper only for toasts, tooltips and overlays, and an app adds it when it
first uses one.

## A dependency change to the stub means two lockfiles

A change to `stub/package.json`, or to its `pnpm-workspace.yaml` overrides,
moves `stub/pnpm-lock.yaml`. It must move this lockfile too, in the same
commit:

1. Refresh `stub/pnpm-lock.yaml` as usual, in `stub/`.
2. From the jSuite root, run `node bin/stub-nuxt-ui/refresh-lockfile.mjs`.
   It writes the Nuxt UI package file in a temporary folder, with the stub's
   workspace file and the stub's lockfile as the start. It runs
   `pnpm install --lockfile-only` there and copies the lockfile back here.
3. Commit both lockfiles.

To bump Nuxt UI itself, change its specifier in `option.json`, then do step 2.

Out-of-step lockfiles are caught in two places:

- `apps/jticket/tests/stubNew.test.ts`, in `pnpm test`, holds this
  lockfile's specifiers and overrides against the Nuxt UI package file and the
  stub's workspace file.
- jStub's test, at the full level, installs the Nuxt UI shape frozen and
  fails at that install.
