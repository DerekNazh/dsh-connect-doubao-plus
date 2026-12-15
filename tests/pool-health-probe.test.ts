/**
 * Borrowed from the multi-open shells: check the session instead of assuming.
 *
 * `doubao-multi-open` runs a credential check on a timer and turns the badge red,
 * because "silently showing a dead session as alive" is the failure its users
 * actually hit. Our pool had the mirror-image bug: a benched account went back
 * into rotation after 60 s with nobody having asked whether it recovered, which
 * is what produced eleven switches in thirteen minutes with no evidence behind
 * any of them.
 *
 * The rules under test: probe only cooling accounts, at most once per interval,
 * release on success, keep the bench on failure, and never throw into the turn.
 */
import { afterEach, expect, describe, it } from 'vitest'

import type { DoubaoCredentials } from '../src/doubao-auth.ts'
import {
  PROBE_INTERVAL_MS,
  healthProbeEnabled,
  probeCoolingAccounts,
  resetHealthProbeState,
} from '../src/doubao-health.ts'
import { isAccountCooling, markAccountUnhealthy, resetRotationState } from '../src/doubao-rotation.ts'

const savedSwitch = process.env.DSH_DOUBAO_HEALTH_PROBE

function credentials(id: string): DoubaoCredentials {
  return { ok: true, header: `sessionid=${id}`, pairs: new Map([['sessionid', id]]) }
}

function candidate(id: string) {
  return { id, credentials: credentials(id) }
}

afterEach(() => {
  resetRotationState()
  resetHealthProbeState()
  if (savedSwitch === undefined) delete process.env.DSH_DOUBAO_HEALTH_PROBE
  else process.env.DSH_DOUBAO_HEALTH_PROBE = savedSwitch
})

describe('pool health probe', () => {
  it('probes a cooling account and releases it when the session answers', async () => {
    markAccountUnhealthy('a', 'session_dead')
    expect(isAccountCooling('a')).toBe(true)
    const outcomes = await probeCoolingAccounts([candidate('a')], { probe: async () => ({ ok: true, detail: '200' }) })
    expect(outcomes).toHaveLength(1)
    expect(outcomes[0]?.released).toBe(true)
    expect(isAccountCooling('a')).toBe(false)
  })

  it('keeps the bench when the probe still fails', async () => {
    markAccountUnhealthy('a', 'session_dead')
    const outcomes = await probeCoolingAccounts([candidate('a')], { probe: async () => ({ ok: false, detail: '401' }) })
    expect(outcomes[0]?.released).toBe(false)
    expect(isAccountCooling('a')).toBe(true)
  })

  it('never probes an account that is not cooling', async () => {
    let calls = 0
    const outcomes = await probeCoolingAccounts([candidate('a')], {
      probe: async () => {
        calls += 1
        return { ok: true, detail: '200' }
      },
    })
    expect(calls).toBe(0)
    expect(outcomes).toHaveLength(0)
  })

  it('probes each account at most once per interval', async () => {
    markAccountUnhealthy('a', 'session_dead')
    let calls = 0
    const probe = async () => {
      calls += 1
      return { ok: false, detail: 'still 710022004' }
    }
    const first = await probeCoolingAccounts([candidate('a')], { probe, now: 1_000 })
    const second = await probeCoolingAccounts([candidate('a')], { probe, now: 1_000 + PROBE_INTERVAL_MS - 1 })
    const third = await probeCoolingAccounts([candidate('a')], { probe, now: 1_000 + PROBE_INTERVAL_MS })
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(0)
    expect(third).toHaveLength(1)
    expect(calls).toBe(2)
  })

  it('caps one pass at two accounts so a cold pool does not fan out', async () => {
    markAccountUnhealthy('a', 'session_dead')
    markAccountUnhealthy('b', 'session_dead')
    markAccountUnhealthy('c', 'session_dead')
    const outcomes = await probeCoolingAccounts([candidate('a'), candidate('b'), candidate('c')], {
      probe: async () => ({ ok: false, detail: 'x' }),
    })
    expect(outcomes).toHaveLength(2)
  })

  it('survives a probe that throws', async () => {
    markAccountUnhealthy('a', 'session_dead')
    const outcomes = await probeCoolingAccounts([candidate('a')], {
      probe: async () => {
        throw new Error('socket hang up')
      },
    })
    expect(outcomes[0]?.ok).toBe(false)
    expect(outcomes[0]?.detail).toContain('socket hang up')
    expect(isAccountCooling('a')).toBe(true)
  })

  it('honours the off switch', async () => {
    process.env.DSH_DOUBAO_HEALTH_PROBE = '0'
    expect(healthProbeEnabled()).toBe(false)
    markAccountUnhealthy('a', 'session_dead')
    const outcomes = await probeCoolingAccounts([candidate('a')], { probe: async () => ({ ok: true, detail: '200' }) })
    expect(outcomes).toHaveLength(0)
    expect(isAccountCooling('a')).toBe(true)
  })

  /**
   * The trap found on the real pool: both accounts answered the passport
   * endpoint while BOTH were refusing chat with a bare 710022004. Releasing a
   * throttled account on a successful probe would restore the hammering.
   */
  it('never releases a throttled account, even though its session is alive', async () => {
    markAccountUnhealthy('a', 'account_limited')
    let calls = 0
    const outcomes = await probeCoolingAccounts([candidate('a')], {
      probe: async () => {
        calls += 1
        return { ok: true, detail: '200' }
      },
    })
    expect(calls).toBe(0)
    expect(outcomes).toHaveLength(0)
    expect(isAccountCooling('a')).toBe(true)
  })
})