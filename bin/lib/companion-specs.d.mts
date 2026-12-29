// Types for companion-specs.mjs, for the specs in apps/jticket/tests that import it.
export interface CompanionSpec { changedPrefix: string, spec: string, why: string }
export interface Companion { spec: string, file: string, why: string }
export const COMPANION_SPECS: readonly CompanionSpec[]
export function companionsOf(paths: readonly string[]): Companion[]
