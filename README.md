# shenyao-doubao-core（神窈豆包核心）

把**已登录的豆包桌面客户端**接成可编程上游的一层 Node 库：请求 / 会话绑定 / 额度 / 账号台账 / 换号判据。**不依赖 DeepSeek Harness，也不以插件形式安装。**

## 它从哪来

本仓是 [Chsw-CC/dsh-connect-doubao-plus](https://github.com/Chsw-CC/dsh-connect-doubao-plus) 的 fork（`v1.3.3`、commit `b112eb5`，MIT；它本身又 fork 自 [Wahwayhale/dsh-connect-doubao](https://github.com/Wahwayhale/dsh-connect-doubao)）。

两个分支：

- `main` —— **上游原样**，只做 `git pull upstream main` 跟进，不改。
- `core` —— 我们的去宿主改造（默认分支）。相对上游的全部改动就是这一个提交，`git diff main..core` 一眼看完。

上游原文 README 留在 `README.upstream.md`。

## 拆掉了什么

| 删掉 | 原因 |
|---|---|
| `src/index.ts` | dsh 插件入口（Loader 装配、`export const name`） |
| `src/doubao-adapter.ts` | `@deepseek-ai/dsh-llm` / `dsh-llm-pi-ai` 的 Provider 适配 |
| `src/client/` | React 设置卡（154KB，依赖宿主 UI 渲染器） |
| `src/cli-doctor.ts` `cli-probe.ts` `bin.ts` | dsh 侧命令行工具 |
| `doubao-config.ts` 里的 `Config` | `@deepseek-ai/schemastery` schema，只被插件入口使用 |

结果：`grep -r "@deepseek-ai" src/` 只剩注释；产物里 0 处真实 import。

## 对外只有三组能力

```js
import { createDoubaoShim, listAccounts, setAccountPool, rotationFor } from 'shenyao-doubao-core'

// 1) 上游请求：起一个只监听回环的 OpenAI 形态端点
const shim = createDoubaoShim({ toolEmulation: () => false }) // 注意：选项是「函数」不是布尔
const base = shim.baseUrlSync()
await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: { authorization: `Bearer ${shim.token()}` },
  body: JSON.stringify({ model: 'doubao-lite', messages: [{ role: 'user', content: '你好' }] }),
})

// 2) 账号台账：密封、组池、切换、导入导出
await listAccounts()                        // { ok, accounts, activeAccountId, poolIds, autoSwitch }
await setAccountPool({ ids, autoSwitch: true })

// 3) 换号判据（纯函数，好测）
rotationFor('quota_exhausted')              // { rotate: true, cooldown: true, persist: true }
```

## 构建与自测

```bash
npm install
npm run typecheck     # tsc --noEmit，0 错
npm run build         # lib/standalone.js（约 370KB）+ .d.ts
```

端到端验收（真打一次上游，不需要 dsh，也不需要插件）：先解出 `%TEMP%\doubao-client-cookies.json`，再

```bash
set USERPROFILE=%TEMP%\core-sandbox
node scripts/e2e-chat.mjs
```

验收记录（2026-12-13，2 号机）：`HTTP 200`、`doubao-lite → seed-lite-7b`、回复「收到」、4.8s；同一份 core 经网关再打一次，`/health ok=true loggedIn=true`、回复「通了」。

## 跟上游的关系

```bash
git fetch upstream
git log --oneline core..upstream/main      # 上游新增了什么
git checkout main && git merge --ff-only upstream/main
git checkout core && git rebase main       # 把我们的一个提交挪到新基线上
```

- 我们的改动只该落在「去宿主化」与「调度策略」两类；协议层（签名、风控头、SSE 解析）尽量与上游一致，否则客户端一升级会同时踩两套坑。
- 若哪天这些改动值得回提，从 `core` 开个分支向上游提 PR 即可——fork 关系已经在了，不需要另建仓。
- 本仓的 GitHub Actions 已关闭（上游那套 CI 面向 dsh 插件，本仓判据在本地跑），工作流文件保持原样不动。
- 已知差异：本仓库 live 模型清单比插件少几条（插件那份由宿主侧补第三方 `person-*`），需要时在调用方补。

## 许可

MIT。保留上游 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`；本仓库新增代码同样以 MIT 发布。