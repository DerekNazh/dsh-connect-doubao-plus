/**
 * Per-account request identity.
 *
 * A single install is one identity: one `device_id`, one `web_id`, one UA. A
 * POOL is not — several accounts presenting the SAME ids is, from the
 * risk-control side, one machine cycling accounts, which is the multi-open
 * signature itself. This module gives every account its own id set and keeps it
 * stable across restarts, which is the request-layer equivalent of the
 * `persist:<id>` partition the third-party multi-open shells get for free from
 * a real browser.
 *
 * Resolution order for a request (one request, one identity, full stop):
 *
 *   1. the account's own entry in `~/.dsh/doubao-identities.json`
 *   2. on first sight of an account, the legacy single-file fingerprint
 *      (`doubao-browser-fingerprint.json`, real values captured from the page)
 *      — ADOPTED by whichever account asks first, so an existing single-account
 *      install keeps exactly the identity it had
 *   3. otherwise derived from the account key: same shape, different digits,
 *      stable forever
 *
 * Accounts are keyed by a hash of the session cookie, never the cookie itself —
 * the same key `doubao-risk-circuit.json` uses, so one account is one key in
 * both files. See docs/RISK-CONTROL.md §8 for the contract.
 */
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { DoubaoCredentials } from './doubao-auth.ts'
import { homeDir } from './doubao-profile.ts'

/** The non-secret query shape one identity presents (`aid`, `device_id`, `web_id`, `fp`, ...). */
export type IdentityQuery = Record<string, string>

/** One account's identity. `captured` came from a real page; `derived` is synthesized. */
export interface AccountIdentity {
  source: 'captured' | 'derived'
  createdAt: string
  userAgent?: string
  referer?: string
  secChUa?: string
  query: IdentityQuery
  /** Set only on the entry that took over the legacy single-file fingerprint. */
  adoptedFrom?: 'legacy'
}

interface IdentityStore {
  version: 1
  identities: Record<string, AccountIdentity>
}

/**
 * Cap on stored identities.
 *
 * A re-login mints a new `sessionid` and therefore a new key, so the file grows
 * on every QR login. Old entries are unreachable, not valuable: keep the newest
 * and drop the rest rather than letting the file grow forever.
 */
const MAX_IDENTITIES = 50

let cache: IdentityStore | undefined

/** Path of the per-account archive. */
export function identityPath(): string {
  return join(homeDir(), '.dsh', 'doubao-identities.json')
}

/**
 * The account key: `sha256(sessionid ?? cookie header).slice(0, 16)`.
 *
 * Must stay byte-identical to the key `doubao-upstream` uses for circuits and
 * cooldowns — a second, slightly different hash would split one account into two
 * unrelated records.
 */
export function accountKeyOf(credentials: DoubaoCredentials | undefined): string {
  if (credentials === undefined || !credentials.ok) return 'anonymous'
  const seed = credentials.pairs.get('sessionid') ?? credentials.header
  return createHash('sha256').update(seed).digest('hex').slice(0, 16)
}

/** Off switch for the whole feature; `0` restores the shared-identity behaviour. */
export function perAccountIdentityEnabled(): boolean {
  const flag = process.env.DSH_DOUBAO_IDENTITY_PER_ACCOUNT
  return flag === undefined ? true : !/^(0|false|off|no)$/i.test(flag.trim())
}

/** Drop the in-process copy. Tests call this; callers never need to. */
export function resetIdentityCache(): void {
  cache = undefined
}

function readStore(): IdentityStore {
  if (cache !== undefined) return cache
  try {
    const parsed = JSON.parse(readFileSync(identityPath(), 'utf8')) as Partial<IdentityStore>
    const identities = parsed?.identities
    cache = {
      version: 1,
      identities: identities !== undefined && typeof identities === 'object' && identities !== null ? identities : {},
    }
  } catch {
    // Missing file is the normal first run; a corrupt one must not fail a turn.
    cache = { version: 1, identities: {} }
  }
  return cache
}

function writeStore(store: IdentityStore): void {
  cache = store
  const path = identityPath()
  const dir = join(homeDir(), '.dsh')
  const tmp = `${path}.tmp`
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, path)
    try {
      chmodSync(path, 0o600)
    } catch {
      // Windows ignores POSIX modes; the write itself already succeeded.
    }
  } catch (error) {
    // Never silent: the identity is still usable in memory for this process, but
    // it will NOT be stable across restarts, and that is worth a line.
    process.stderr.write(`[identity] cannot persist ${path}: ${(error as Error).message}\n`)
  }
}

/** Read the legacy single-file fingerprint, if this machine ever captured one. */
function readLegacyFingerprint(): {
  userAgent?: string
  referer?: string
  secChUa?: string
  query?: IdentityQuery
} | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(homeDir(), '.dsh', 'doubao-browser-fingerprint.json'), 'utf8')) as {
      userAgent?: unknown
      referer?: unknown
      secChUa?: unknown
      query?: unknown
    }
    if (parsed === null || typeof parsed !== 'object') return undefined
    const query = parsed.query
    return {
      ...(typeof parsed.userAgent === 'string' ? { userAgent: parsed.userAgent } : {}),
      ...(typeof parsed.referer === 'string' ? { referer: parsed.referer } : {}),
      ...(typeof parsed.secChUa === 'string' ? { secChUa: parsed.secChUa } : {}),
      ...(query !== null && typeof query === 'object' ? { query: query as IdentityQuery } : {}),
    }
  } catch {
    return undefined
  }
}

/** Deterministic digits from a seed. Same account, same digits, forever. */
function deriveDigits(seed: string, salt: string, length: number): string {
  const hex = createHash('sha256').update(`${salt}:${seed}`).digest('hex')
  let out = ''
  for (let index = 0; out.length < length; index += 1) {
    const byte = Number.parseInt(hex.slice((index * 2) % 64, ((index * 2) % 64) + 2), 16)
    out += String(byte % 10)
  }
  // Doubao ids never start with 0; a leading zero is the one shape a real id
  // cannot have.
  return out.startsWith('0') ? `1${out.slice(1)}` : out
}

/**
 * The id set a fresh account gets: real shapes, per-account digits.
 *
 * Only the id fields are replaced. Everything else (`aid`, versions, platform
 * flags) stays the shared client shape — those describe the CLIENT, not the
 * install, and diverging there would be a second inconsistency.
 */
export function derivedIdentityIds(accountKey: string): { device_id: string; tea_uuid: string; web_id: string; fp: string } {
  const deviceId = deriveDigits(accountKey, 'device', 16)
  return {
    device_id: deviceId,
    tea_uuid: deviceId,
    web_id: deriveDigits(accountKey, 'web', 19),
    fp: `verify_${deviceId}`,
  }
}

function pruneIdentities(identities: Record<string, AccountIdentity>): Record<string, AccountIdentity> {
  const keys = Object.keys(identities)
  if (keys.length <= MAX_IDENTITIES) return identities
  const ordered = keys
    .map((key) => ({ key, at: Date.parse(identities[key]?.createdAt ?? '') || 0 }))
    .sort((left, right) => right.at - left.at)
  const kept: Record<string, AccountIdentity> = {}
  for (const entry of ordered.slice(0, MAX_IDENTITIES)) {
    const identity = identities[entry.key]
    if (identity !== undefined) kept[entry.key] = identity
  }
  return kept
}

/**
 * The identity THIS request must present, creating and persisting one when the
 * account has never been seen.
 *
 * `undefined` means "no per-account identity applies" — only for anonymous
 * credentials, where no request can succeed anyway.
 */
export function identityForAccount(credentials: DoubaoCredentials | undefined): AccountIdentity | undefined {
  const key = accountKeyOf(credentials)
  if (key === 'anonymous') return undefined
  const store = readStore()
  const existing = store.identities[key]
  if (existing !== undefined && existing.query !== undefined && Object.keys(existing.query).length > 0) {
    return existing
  }

  const legacy = readLegacyFingerprint()
  const legacyTaken = Object.values(store.identities).some((entry) => entry.adoptedFrom === 'legacy')
  const createdAt = new Date().toISOString()

  const identity: AccountIdentity = legacy !== undefined && !legacyTaken
    ? {
        // An install that already captured real page values keeps them, exactly
        // once: the second account cannot inherit a first account's identity.
        source: 'captured',
        createdAt,
        ...(legacy.userAgent === undefined ? {} : { userAgent: legacy.userAgent }),
        ...(legacy.referer === undefined ? {} : { referer: legacy.referer }),
        ...(legacy.secChUa === undefined ? {} : { secChUa: legacy.secChUa }),
        query: legacy.query ?? {},
        adoptedFrom: 'legacy',
      }
    : {
        source: 'derived',
        createdAt,
        query: derivedIdentityIds(key),
      }

  const identities = pruneIdentities({ ...store.identities, [key]: identity })
  writeStore({ version: 1, identities })
  return identity
}

/**
 * Store a real captured identity for an account (doctor `--fingerprint` path).
 *
 * Exported so a capture flow can write per-account values instead of
 * overwriting one file that every account shares.
 */
export function writeAccountIdentity(
  accountKey: string,
  fingerprint: { userAgent?: string; referer?: string; secChUa?: string; query?: IdentityQuery },
): AccountIdentity {
  const store = readStore()
  const identity: AccountIdentity = {
    source: 'captured',
    createdAt: new Date().toISOString(),
    ...(fingerprint.userAgent === undefined ? {} : { userAgent: fingerprint.userAgent }),
    ...(fingerprint.referer === undefined ? {} : { referer: fingerprint.referer }),
    ...(fingerprint.secChUa === undefined ? {} : { secChUa: fingerprint.secChUa }),
    query: fingerprint.query ?? {},
  }
  const identities = pruneIdentities({ ...store.identities, [accountKey]: identity })
  writeStore({ version: 1, identities })
  return identity
}

/** Every stored identity, for the admin surface. Never contains credentials. */
export function listAccountIdentities(): Record<string, AccountIdentity> {
  return { ...readStore().identities }
}