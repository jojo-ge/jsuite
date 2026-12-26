import antfu from '@antfu/eslint-config'

// bin/check lints with `--cache --cache-strategy content`: a file whose content
// and this config are unchanged is not linted again. That is sound only while
// one file's result depends on that file and this config alone. A type-aware
// rule (`typescript: { tsconfigPath }`) or a cross-file rule (an import
// resolver that checks other files) breaks that: drop the cache flags in
// bin/lib/eslint-cache.ts before adding one.
//
// Flat config resolves a rule by the **last matching block**, not by union: a
// second block naming `ts/no-restricted-imports` over the same path silently
// replaces the first's patterns rather than adding to them. The two bans below
// cover paths that never overlap; a ban over a path one of them covers goes
// into that block.
export default antfu({
  typescript: true,
  ignores: ['.claude/**', 'bin/**', '**/*.md'],
  rules: {
    'node/prefer-global/process': 'off',
    'ts/no-explicit-any': 'error',
  },
}).append({
  // ADR-0004: the UI layer names no server or app concept. It depends only on
  // its own vocabulary (layers/ui/app/utils/types) and on ports (injection keys
  // the layer declares and an app plugin binds), never on its consumer's server
  // types or data composables.
  files: ['layers/ui/**/*.{ts,vue}'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      patterns: [
        {
          group: ['~~/server', '~~/server/*', '~~/server/**'],
          message: 'UI layer must not import server types (ADR-0004): twin the shape in layers/ui/app/utils/types and transform at the composable.',
        },
        {
          group: ['~/composables', '~/composables/*', '~/composables/**'],
          message: 'UI layer must not import app composables (ADR-0004): define a UI-vocabulary twin in layers/ui/app/utils/types, or a port — an injection key the layer declares and an app plugin binds.',
        },
      ],
    }],
  },
}).append({
  // ADR-0005: app routes source `db` from the handler context (`ctx.db`), never
  // by calling `useDrizzle()` directly.
  files: ['server/routes/api/**/*.ts'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      patterns: [
        {
          group: ['**/database', '**/database/index'],
          importNames: ['useDrizzle'],
          message: 'Routes source the Drizzle handle from the handler context: use `ctx.db` (ADR-0005), not `useDrizzle()`.',
        },
      ],
    }],
  },
}).append({
  // The preset turns its pnpm rules on when the repo holds a pnpm-workspace.yaml.
  // With the preset's options, this rule writes `shellEmulator: true` and
  // `trustPolicy: no-downgrade` into that file on each `eslint --fix`. One
  // changes how pnpm runs scripts and the other which versions it refuses, so
  // each is a decision and not a lint fix. The decision: `trustPolicy:
  // no-downgrade` goes in and `shellEmulator` stays out. So the rule runs with
  // the repo's own options. The fix writes the `trustPolicy` line back when it
  // is gone, and a `shellEmulator` line fails with no fix.
  files: ['pnpm-workspace.yaml'],
  rules: {
    'pnpm/yaml-enforce-settings': ['error', {
      settings: { trustPolicy: 'no-downgrade' },
      forbiddenFields: ['shellEmulator'],
    }],
  },
})
