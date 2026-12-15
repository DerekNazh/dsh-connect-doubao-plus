/**
 * Per-account identity contract (docs/RISK-CONTROL.md §8).
 *
 * The rule under test is the one a pool cannot afford to get wrong: two accounts
 * must never present the same install id, the same account must present the SAME
 * id across restarts, and one request must not mix a derived query with the
 * shared body ids. A captured page identity is adopted once — never shared.
 */
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { DoubaoCredentials } from '../src/doubao-auth.ts'
import {
  accountKeyOf,
  derivedIdentityIds,
  identityForAccount,
  identityPath,
  listAccountIdentities,
  perAccountIdentityEnabled,
  resetIdentityCache,
  writeAccountIdentity,
} from '../src/doubao-identity.ts'
import { buildQueryUrl } from '../src/doubao-upstream.ts'

let home: string
const savedUserProfile = process.env.USERPROFILE
const savedHome = process.env.HOME
const savedSwitch = process.env.DSH_DOUBAO_IDENTITY_PER_ACCOUNT

function credentialsOf(sessionId: string): DoubaoCredentials {
  return {
    ok: true,
    header: `sessionid=${sessionId}; ttwid=t`,
    pairs: new Map([
      ['sessionid', sessionId],
      ['ttwid', 't'],
    ]),
  }
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'doubao-identity-'))
  process.env.USERPROFILE = home
  process.env.HOME = home
  delete process.env.DSH_DOUBAO_IDENTITY_PER_ACCOUNT
  resetIdentityCache()
})

afterEach(() => {
  resetIdentityCache()
  if (savedUserProfile === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = savedUserProfile
  if (savedHome === undefined) delete process.env.HOME
  else process.env.HOME = savedHome
  if (savedSwitch === undefined) delete process.env.DSH_DOUBAO_IDENTITY_PER_ACCOUNT
  else process.env.DSH_DOUBAO_IDENTITY_PER_ACCOUNT = savedSwitch
  rmSync(home, { recursive: true, force: true })
})

describe('per-account identity', () => {
  it('gives two accounts two different install ids', () => {
    const a = identityForAccount(credentialsOf('session-a'))
    const b = identityForAccount(credentialsOf('session-b'))
    expect(a?.query.device_id).toBeTypeOf('string')
    expect(a?.query.device_id).not.toBe(b?.query.device_id)
    expect(a?.query.web_id).not.toBe(b?.query.web_id)
    expect(a?.query.fp).not.toBe(b?.query.fp)
  })

  it('keeps one account stable even after the in-process cache is dropped', () => {
    const first = identityForAccount(credentialsOf('session-a'))
    resetIdentityCache()
    const second = identityForAccount(credentialsOf('session-a'))
    expect(second?.query).toEqual(first?.query)
    expect(second?.source).toBe('derived')
  })

  it('derives real-shaped ids: 16-digit device_id, 19-digit web_id, verify_ prefix', () => {
    const ids = derivedIdentityIds(accountKeyOf(credentialsOf('session-a')))
    expect(ids.device_id).toMatch(/^[1-9]\d{15}$/)
    expect(ids.web_id).toMatch(/^[1-9]\d{18}$/)
    expect(ids.fp).toBe(`verify_${ids.device_id}`)
    expect(ids.tea_uuid).toBe(ids.device_id)
  })

  it('adopts a captured page identity exactly once, then derives for the next account', () => {
    mkdirSync(join(home, '.dsh'), { recursive: true })
    writeFileSync(
      join(home, '.dsh', 'doubao-browser-fingerprint.json'),
      JSON.stringify({
        userAgent: 'Mozilla/5.0 real-page',
        referer: 'https://www.doubao.com/chat/',
        secChUa: '"Chromium";v="147"',
        query: { aid: '582478', device_id: '1111111111111111', web_id: '2222222222222222222', fp: 'verify_1111111111111111' },
      }),
      'utf8',
    )

    const first = identityForAccount(credentialsOf('session-a'))
    const second = identityForAccount(credentialsOf('session-b'))
    expect(first?.source).toBe('captured')
    expect(first?.adoptedFrom).toBe('legacy')
    expect(first?.query.device_id).toBe('1111111111111111')
    expect(first?.userAgent).toBe('Mozilla/5.0 real-page')
    expect(second?.source).toBe('derived')
    expect(second?.query.device_id).not.toBe('1111111111111111')
  })

  it('persists to one file, keyed by hash, never by cookie text', () => {
    identityForAccount(credentialsOf('session-a'))
    const raw = readFileSync(identityPath(), 'utf8')
    expect(raw).not.toContain('session-a')
    const stored = listAccountIdentities()
    expect(Object.keys(stored)).toEqual([accountKeyOf(credentialsOf('session-a'))])
  })

  it('does not answer for anonymous credentials', () => {
    expect(identityForAccount(undefined)).toBeUndefined()
    expect(identityForAccount({ ok: false, header: '', pairs: new Map(), reason: 'no session' })).toBeUndefined()
  })

  it('honours the rollback switch', () => {
    process.env.DSH_DOUBAO_IDENTITY_PER_ACCOUNT = '0'
    expect(perAccountIdentityEnabled()).toBe(false)
  })

  it('replaces a derived entry when a real identity is captured later', () => {
    const key = accountKeyOf(credentialsOf('session-a'))
    identityForAccount(credentialsOf('session-a'))
    writeAccountIdentity(key, { userAgent: 'captured-ua', query: { device_id: '3333333333333333' } })
    resetIdentityCache()
    const again = identityForAccount(credentialsOf('session-a'))
    expect(again?.source).toBe('captured')
    expect(again?.query.device_id).toBe('3333333333333333')
    expect(again?.userAgent).toBe('captured-ua')
  })
})

describe('request identity stays whole', () => {
  it('keeps the client shape (aid, versions) while replacing only the install ids', () => {
    const credentials = credentialsOf('session-a')
    const url = buildQueryUrl('https://www.doubao.com/chat/completion', credentials)
    const params = new URL(url).searchParams
    // The install ids come from the account…
    expect(params.get('device_id')).toBe(derivedIdentityIds(accountKeyOf(credentials)).device_id)
    // …and the client half is still there. A derived identity that DROPPED these
    // would look like a browser the client never ships.
    expect(params.get('aid')).toBe('582478')
    expect(params.get('pc_version')).toBeTruthy()
    expect(params.get('device_platform')).toBe('web')
  })

  it('gives two accounts different device_id in the real query string', () => {
    const first = new URL(buildQueryUrl('https://www.doubao.com/chat/completion', credentialsOf('session-a')))
    const second = new URL(buildQueryUrl('https://www.doubao.com/chat/completion', credentialsOf('session-b')))
    expect(first.searchParams.get('device_id')).not.toBe(second.searchParams.get('device_id'))
    expect(first.searchParams.get('web_id')).not.toBe(second.searchParams.get('web_id'))
  })
})