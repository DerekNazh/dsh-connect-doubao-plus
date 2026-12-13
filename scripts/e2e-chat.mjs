/**
 * 端到端验收：只用本包，起 shim 并真实打一次 chat。
 *
 * 前置：先解出一份 cookie 到 %TEMP%\doubao-client-cookies.json，且
 * USERPROFILE 指向一个空沙箱（避免覆盖真实凭据）。
 *
 *   set USERPROFILE=%TEMP%\core-sandbox
 *   node scripts/e2e-chat.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const api = await import('../lib/standalone.js')

const cookiesFile = path.join(os.tmpdir(), 'doubao-client-cookies.json')
if (!fs.existsSync(cookiesFile)) {
  console.error(`缺 cookie 文件：${cookiesFile}（先跑网关技能的 decrypt-cookies.mjs）`)
  process.exit(2)
}

const raw = JSON.parse(fs.readFileSync(cookiesFile, 'utf8'))
const pairs = new Map(Object.entries(raw.cookies ?? {}))
console.log('cookie 条数', pairs.size)

api.saveBrowserCredentials(pairs)
console.log('已写入沙箱凭据:', api.hasBrowserCredentials())

const shim = api.createDoubaoShim({ toolEmulation: () => false })
const base = typeof shim.baseUrl === 'function' ? await shim.baseUrl() : shim.baseUrlSync()
const token = typeof shim.token === 'function' ? shim.token() : shim.token

const t0 = Date.now()
const res = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({
    model: 'doubao-lite',
    messages: [{ role: 'user', content: '只回两个字：收到' }],
    max_tokens: 32,
    stream: false,
  }),
})
const text = await res.text()
console.log('HTTP', res.status, '耗时', Date.now() - t0, 'ms')
console.log('响应', text.slice(0, 600))

await shim.close?.()
process.exit(res.ok ? 0 : 1)