/**
 * du-doubao-core 的唯一入口。
 *
 * 拆分自 Chsw-CC/dsh-connect-doubao-plus v1.3.3（MIT），去掉了 dsh 宿主的
 * 插件入口、Provider 适配器与 React 界面，只留「跟豆包说话」这一层：
 *
 *   - createDoubaoShim()  → 上游请求（SSE、会话绑定、额度、工具围栏）
 *   - accounts.*          → 账号台账（密封、组池、切换、导入导出）
 *   - rotation.*          → 换号判据（失败类型 → 换不换、写不写回）
 *   - auth.*              → 凭据读写（legacy 单账号 + 台账）
 *
 * 不依赖 @deepseek-ai/*，不向任何宿主注册配置或路由。
 * @module du-doubao-core
 */

export { createDoubaoShim } from './doubao-shim.ts'
export type { DoubaoShim, DoubaoShimOptions } from './doubao-shim.ts'

export {
  loadDoubaoCredentials,
  saveBrowserCredentials,
  loadBrowserCredentials,
  hasBrowserCredentials,
  CORE_AUTH_COOKIE_NAMES,
  REQUIRED_COOKIE_NAMES,
} from './doubao-auth.ts'

export {
  browserLogin,
} from './doubao-auth-browser.ts'
export type { BrowserLoginOptions, BrowserLoginResult } from './doubao-auth-browser.ts'

export {
  listAccounts,
  setActiveAccount,
  setAccountPool,
  renameAccount,
  removeAccount,
  registerLoggedInAccount,
  exportAccounts,
  importAccounts,
  autoSwitchEnabled,
  accountCandidates,
  loadAccountCredentials,
} from './doubao-accounts.ts'

export { rotationFor } from './doubao-rotation.ts'

export { fetchQuota, findWindow, millisUntilReset, peekQuota, remainingTotal } from './doubao-quota.ts'
export type { DoubaoQuota } from './doubao-quota.ts'

export { liveModels, peekModels } from './doubao-discovery.ts'
export { DOUBAO_MODELS } from './doubao-catalog.ts'
export { homeDir } from './doubao-profile.ts'