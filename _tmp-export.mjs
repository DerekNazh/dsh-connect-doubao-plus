// 临时：导出账号备份并加密（明文只在内存与本地临时路径）。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { exportAccounts, listAccounts } from './lib/standalone.js'

const pass = process.env.ACC_PASS
if (!pass) { console.error('need ACC_PASS'); process.exit(2) }

const view = listAccounts()
console.log('accounts_in_ledger=' + (view.accounts || []).length + ' active=' + (view.activeAccountId || 'none'))

const { backup, skipped } = exportAccounts()
console.log('exported=' + (backup.accounts || []).length + ' skipped=' + skipped)

const plain = Buffer.from(JSON.stringify(backup), 'utf8')
const key = crypto.scryptSync(pass, 'doubao-pool-transfer', 32)
const iv = crypto.randomBytes(12)
const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
const ct = Buffer.concat([cipher.update(plain), cipher.final()])
const tag = cipher.getAuthTag()

const out = path.join(process.env.TEMP, 'acc-backup.enc')
fs.writeFileSync(out, Buffer.concat([iv, tag, ct]))
console.log('enc=' + out + ' bytes=' + fs.statSync(out).size)
