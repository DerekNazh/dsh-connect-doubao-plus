/**
 * Pool health probe — the one thing worth borrowing from the multi-open shells.
 *
 * WHAT THEY DO. `doubao-multi-open` keeps every account in its own Electron
 * `persist:<id>` partition and runs a credential check on a timer: it asks the
 * passport endpoint whether the session is still signed in, and flips the
 * sidebar badge to red when it is not. It never asks whether the ACCOUNT is
 * rate-limited, because that is not its business — it just refuses to show a
 * dead session as alive.
 *
 * WHY THAT TRANSFERS. Our pool had the opposite gap: an account that failed was
 * benched for `ACCOUNT_COOLDOWN_MS` (60 s) and then put back into rotation with
 * nobody having checked whether it recovered. The visible symptom was the
 * ping-pong in the activity ledger: A fails, B fails, A again — 11 switches in
 * 13 minutes, every one of them a guess.
 *
 * So: probe, don't guess. But probe CHEAPLY and only where it pays —
 *
 *   - only accounts currently cooling (a healthy account needs no proof),
 *   - only once per `PROBE_INTERVAL_MS` per account (a probe is still a request
 *     leaving the machine and still traffic on that account),
 *   - through the passport endpoint, which consumes no inference quota
 *     (`probeAccount`), so a wrong guess costs nothing,
 *   - never fatal: a probe that throws is recorded and the cooldown stays.
 *
 * A successful probe clears the cooldown. A failed one keeps it. Neither touches
 * the risk circuit — a live session says nothing about whether a slider is
 * still up, and pretending otherwise is how a challenge gets re-entered.
 */
import type { DoubaoCredentials } from './doubao-auth.ts'
import { clearAccountCooldown, cooldownReason } from './doubao-rotation.ts'
import { probeAccount } from './doubao-upstream.ts'

/** A probe is itself traffic: this account gets one at most this often. */
export const PROBE_INTERVAL_MS = 5 * 60_000

/** Accounts probed in one pass. Keeps a cold pool from fanning out a burst. */
export const PROBE_BATCH = 2

/**
 * The only failures a passport check can settle.
 *
 * A live session refutes `session_dead` and nothing else. It does NOT refute
 * `account_limited` (measured 2026-12-15: both accounts answered the passport
 * endpoint while both were throttled on chat) and it does not refute
 * `rate_limited`. Releasing those on a successful probe would restore exactly
 * the hammering this module exists to stop.
 */
const PROBE_REFUTABLE: ReadonlySet<string> = new Set(['session_dead'])

export interface ProbeCandidate {
  id: string
  credentials: DoubaoCredentials
}

export interface ProbeOutcome {
  accountId: string
  ok: boolean
  detail: string
  /** True when this probe released the account back into rotation. */
  released: boolean
}

let lastProbeAt = new Map<string, number>()

/** Off switch; `0` restores "bench for 60 s and hope". */
export function healthProbeEnabled(): boolean {
  const flag = process.env.DSH_DOUBAO_HEALTH_PROBE
  return flag === undefined ? true : !/^(0|false|off|no)$/i.test(flag.trim())
}

/** Forget probe timestamps. Only for tests. */
export function resetHealthProbeState(): void {
  lastProbeAt = new Map()
}

/**
 * Re-check every cooling account that is due, and release the ones that answer.
 *
 * Returns one outcome per probe actually sent. An empty array is the normal,
 * healthy case: nothing was cooling, or nothing was due yet.
 */
export async function probeCoolingAccounts(
  roster: readonly ProbeCandidate[],
  options: {
    now?: number
    probe?: (credentials: DoubaoCredentials) => Promise<{ ok: boolean; detail: string }>
    isCooling?: (id: string) => boolean
    reason?: (id: string) => string | undefined
  } = {},
): Promise<ProbeOutcome[]> {
  if (!healthProbeEnabled()) return []
  const now = options.now ?? Date.now()
  const probe = options.probe ?? ((credentials: DoubaoCredentials) => probeAccount(credentials))
  const cooling = options.isCooling ?? ((id: string) => cooldownReason(id) !== undefined)
  const reason = options.reason ?? ((id: string) => cooldownReason(id))

  const due = roster
    .filter((entry) => entry.credentials.ok && cooling(entry.id))
    .filter((entry) => {
      const why = reason(entry.id)
      return why === undefined || PROBE_REFUTABLE.has(why)
    })
    .filter((entry) => {
      const previous = lastProbeAt.get(entry.id)
      return previous === undefined || now - previous >= PROBE_INTERVAL_MS
    })
    .slice(0, PROBE_BATCH)

  const outcomes: ProbeOutcome[] = []
  for (const entry of due) {
    lastProbeAt.set(entry.id, now)
    let result: { ok: boolean; detail: string }
    try {
      result = await probe(entry.credentials)
    } catch (error) {
      // Never silent, never fatal: the cooldown simply stays.
      result = { ok: false, detail: `probe failed: ${(error as Error).message}` }
    }
    if (result.ok) clearAccountCooldown(entry.id)
    outcomes.push({
      accountId: entry.id,
      ok: result.ok,
      detail: result.detail,
      released: result.ok,
    })
    process.stderr.write(
      result.ok
        ? `[health] ${entry.id} answered the probe; back in rotation\n`
        : `[health] ${entry.id} still failing the probe (${result.detail}); cooldown stands\n`,
    )
  }
  return outcomes
}