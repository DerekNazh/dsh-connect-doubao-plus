/**
 * The host's import list, pinned.
 *
 * WHY THIS FILE EXISTS. On 2026-12-15 the pool on hk stopped booting after a pull:
 * `server.mjs` imports `installAccountProvider` and `refreshDiscovery` from this
 * entry, and a refactor had quietly dropped both from the export list. Nothing in
 * the suite noticed, because every test imported the deep module directly instead
 * of the entry the host actually loads — the failure only appeared as a
 * `SyntaxError: does not provide an export named …` at boot, i.e. total outage.
 *
 * So: assert the names, from the entry, not from the module they live in.
 */
import { describe, expect, it } from 'vitest'

import * as standalone from '../src/standalone.ts'

/** Exactly what the host shell imports; keep in step with server.mjs. */
const HOST_IMPORTS = ['createDoubaoShim', 'listAccounts', 'liveModels', 'refreshDiscovery', 'installAccountProvider', 'setAccountPool'] as const

/** Used by the admin surface and by per-account identity work. */
const IDENTITY_EXPORTS = ['identityForAccount', 'accountKeyOf', 'listAccountIdentities', 'derivedIdentityIds'] as const

describe('standalone entry', () => {
  it('exports everything the host shell imports', () => {
    for (const name of HOST_IMPORTS) {
      expect(typeof (standalone as Record<string, unknown>)[name], name).toBe('function')
    }
  })

  it('exports the per-account identity surface', () => {
    for (const name of IDENTITY_EXPORTS) {
      expect(typeof (standalone as Record<string, unknown>)[name], name).toBe('function')
    }
  })
})