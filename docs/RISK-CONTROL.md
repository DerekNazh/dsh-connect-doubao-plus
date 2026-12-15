# 710022004：逆向结论与插件侧对策

## 0. 一句话

`710022004` 不是限流，是字节风控系统（shark）的**滑块人机验证**。插件的 Node 直连在"请求身份"上对不上号，于是被要求验证。
插件不能、也不应该自动过滑块；能修的是两件事——**把请求换到真实浏览器**，以及**把该由人做的那一步做成一键操作**。

## 1. 证据链

| 证据 | 内容 |
|---|---|
| 抓包（M1 §7.1） | `STREAM_ERROR { error_code: 710022004, error_msg: "rate limit" }`，`extra.decision = { from: "shark_admin", type: "verify", subtype: "slide" }` |
| 本地状态（2026-11-23） | `~/.dsh/doubao-risk-circuit.json` = `{"until": 1795407412900}` → 11:16:52 打开、12:16:52 到期（默认 60 分钟熔断） |
| 配置现状 | `~/.dsh/doubao-browser-relay.json` 与 `doubao-browser-fingerprint.json` **都不存在** → 本次走的是 Node 直连，不是官方页面中继 |
| 代码自述 | `doubao-upstream.ts` 顶部注释：UA / Referer / sec-ch-ua 任一错就会把可用会话变成 `710022004 rate limited`；middleware 注释：web cookie + 桌面端 id "正是能触发 710022004 的错配" |

## 2. 为什么会命中（按可能性排序）

1. **身份两半不一致（主因）**。cookie 来自网页扫码登录（web 身份），请求头与 query 却是桌面客户端（`SamanthaDoubao/2.31.4` UA、`chrome://doubao-chat/` Referer、`aid=582478`、`client_platform=pc_client`、`doubao_device_platform=desktop`）。风控比对的正是"会话属于谁"与"请求自称是谁"。
2. **设备指纹是全插件共享的常量**。`device_id / tea_uuid / web_id / fp` 写死在 `CLIENT_PARAMS` 里，公开仓库 → 风控按 `device_id` 聚合时看到的是"同一台设备、大量账号与请求"。
3. **传输层指纹对不上**。Node `fetch`（undici）的 TLS / HTTP2 / 头序与 Chrome 不同；请求头可以改，TLS 指纹改不了——只有真浏览器能对上。
4. **频率是次要因素**。插件已经单并发 + 8 秒间隔 + 60 分钟熔断，正常使用不会因为"发得快"被判定。

## 3. 不能做什么

自动过滑块（打码平台、OCR、轨迹模拟）属于绕过人机验证，且**会让风控更严**（官方提示"反复重试会让验证更严格"）。
本仓库不实现，也不建议接第三方打码。

## 4. 已落地（本次改动）

- **扫码登录时自动抓取网页身份**：`browserLogin` 在同一浏览器、同一时刻记录 UA / Referer / sec-ch-ua / query，写进 `~/.dsh/doubao-browser-fingerprint.json`。新用户零配置；配置与 cookie 天然一致。
- `dsh-connect-doubao-doctor --fingerprint`：老用户补抓一次（或身份过期后重抓）。
- `dsh-connect-doubao-doctor --verify`：用插件自己的浏览器配置（`~/.dsh/doubao-browser-profile`）打开官方页面，由人完成滑块/扫码。
- `dsh-connect-doubao-doctor --resume`：验证完成后清掉本地熔断，下一轮立刻真正发请求。
- `dsh-connect-doubao-doctor --relay on|off`：把普通对话切到官方页面中转（真浏览器自己签名、自己选模型）；任务模式与生图仍走插件自己的通道。
- **本地熔断 ≠ 服务端风控**：`DoubaoUpstreamError.local` 标记"这轮根本没发出去"，文案分别指向 `--resume`（本地）与 `--verify`（服务端）。
- **测试与真实账号隔离**：`tests/setup-env.ts` 注入熔断/节流状态。此前 `npm run check` 会被这台机器真实的 60 分钟熔断与 8 秒节流打成 13 个红，现在 269 例全绿。

## 5. 操作顺序（现在就可用）

```powershell
# 0) 从旧版本升级上来、登录过但没抓过身份：先补一次（新用户扫码时已自动完成）
npx dsh-connect-doubao-doctor --fingerprint

# 1) 仍然被要求验证时，打开官方页面人工完成滑块
npx dsh-connect-doubao-doctor --verify

# 2) 验证完成后解除本地冷却（否则要等到 12:16:52）
npx dsh-connect-doubao-doctor --resume

# 3)（推荐）以后对话都走真实浏览器，从源头不再触发
npx dsh-connect-doubao-doctor --relay on
```

> `--relay on` 需要该 profile 已登录；`--relay on` 发现没有可用浏览器配置时会提示先跑 `--verify`。

## 6. 直连身份对齐（已做）

```powershell
npx dsh-connect-doubao-doctor --fingerprint
```

它连上官方页面（没有就自己开一个，用完关掉），打开 `Network` 域、**reload 一次页面**，然后从页面自己发出的第一条 `www.doubao.com/...?aid=...` 请求上取：

- `User-Agent` / `Referer` / `sec-ch-ua`（页面真实值，不是桌面端常量）
- 完整 query（`aid`、`device_id`、`web_id`、`fp`、`device_platform` …）

写入 `~/.dsh/doubao-browser-fingerprint.json`，`doubao-upstream` 的 `buildHeaders` / `buildQueryUrl` 会**整体替换**桌面端常量。
只 reload、不发消息，不消耗推理额度；`msToken` / `a_bogus` / `web_tab_id` 这类一次性参数会被剔除，绝不落盘。**重启宿主后生效。**

## 7. 相关开关

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `DSH_DOUBAO_BROWSER_RELAY` | 未设 | `1` 强制走官方页面，`0` 强制直连（测试用） |
| `DSH_DOUBAO_RISK_COOLDOWN_MS` | 3600000 | 命中风控后的本地熔断时长，`0` 关闭 |
| `DSH_DOUBAO_MIN_INTERVAL_MS` | 8000 | 直连两次请求的最小间隔 |
| `DSH_DOUBAO_RELAY_DEBUG` | 未设 | `1` 时把中继过程写进 `~/.dsh/doubao-relay-debug.log` |
| `DSH_DOUBAO_IDENTITY_PER_ACCOUNT` | `1` | `0` 回到「所有号共用一套身份」的旧行为（回滚开关） |

## 8. 每号独立身份存档（多号必做）

### 8.1 为什么

单号装一个身份文件就够。**多号共用一个身份文件是结构性错误**：`CLIENT_PARAMS` 里的
`device_id` / `tea_uuid` / `web_id` / `fp` 是「一台机器」的 id，几个号都拿同一套去发请求，
风控侧看到的就是「一台机器上轮流登录了好几个账号」，也就是多开特征。

对照第三方多开器（`doubao-multi-open` 用 Electron `persist:<id>` 分区）：
它们给每个号一个独立浏览器分区，Cookie 与存储天然隔离。我们这边没有浏览器，只能在
**请求身份这一层**做等价的事——一个号一套 id，且**跨重启稳定**。

### 8.2 契约

文件：`~/.dsh/doubao-identities.json`（`0600`，原子写：先写 `.tmp` 再 `rename`）

```jsonc
{
  "version": 1,
  "identities": {
    "<accountKey>": {
      "source": "captured" | "derived",
      "createdAt": "2026-12-15T10:00:00.000Z",
      "userAgent": "…",       // 仅 captured
      "referer": "…",         // 仅 captured
      "secChUa": "…",         // 仅 captured
      "query": { "aid": "582478", "device_id": "…", "web_id": "…", "fp": "…" } // 仅 captured
    }
  }
}
```

`accountKey` 复用 `doubao-upstream` 已有的账号键：
`sha256(sessionid ?? cookie header).slice(0, 16)`。**只存哈希，不存 Cookie**——与
`doubao-risk-circuit.json` 的按号键同一口径，两个文件里的同一个号能对上。

### 8.3 解析顺序（一次请求只认一套身份）

1. `identities[accountKey]` 命中 → 用它（`captured` 或 `derived`）
2. 未命中，且存在旧版 `~/.dsh/doubao-browser-fingerprint.json` → 用它（单号装机的既有行为不变）
3. 都未命中 → **按 `accountKey` 派生**一套 id 并落盘（`source: "derived"`）

派生规则：只改随机种子，**格式与真实值同形**，保证跨重启不变。

- `device_id` = 16 位数字，`tea_uuid` = `device_id`
- `fp` = `verify_<device_id>`
- `web_id` = 19 位数字
- 其余字段（`aid` / `pc_version` / `chromium_version` / 平台类）继续取 `CLIENT_PARAMS`

一致性要求：同一次请求里 **query 与 body 必须来自同一个身份**——
`local_device_id` / `device_id`（任务桥与工作区回包）跟 query 走同一套，不允许 query 用派生值、
body 用常量值。

### 8.4 边界与失效

- 派生身份**不等于**真浏览器身份。它有 TLS / HTTP2 指纹仍对不上的残留风险（见第 2 节排序），
  只能消除「多号共用一套 id」这一条，不能替代 `--fingerprint` 抓的真值。
- 换号后 `accountKey` 变，身份自动跟着变；不需要清理。
- 用户的 Cookie 变化（重新扫码）会换 `accountKey`，旧条目留在文件里不删；条目上限 50，
  超出按 `createdAt` 丢最旧。
- 文件损坏 / 不可写：记 `[identity]` 一行 stderr，退回第 2/3 步之外的最后兜底
  （`CLIENT_PARAMS`），**不抛错**——身份问题不该让一次对话直接失败。

## 9. 借自两个开源多开项目：只借不幻觉

两个仓库都不做规避，README 里明写「账号是否被风控由官方判定，任何工具都不做也不会做规避」。
它们真正解决的是**把一个进程变成 N 个互不认识的客户端**，以及**不把死掉的会话当活的用**。
这两条我们能借，第三条（出口 IP、TLS 指纹）它们没有，也借不到。

### 9.1 逐项对照

| 它们做的事 | `doubao-multi-open` | `doubao-multi-instance` | 我们 | 判据 |
| --- | --- | --- | --- | --- |
| 每号独立存储 | `persist:<id>` 分区，Cookie / localStorage / IndexedDB / cache 全隔离 | `--user-data-dir` 每号一份 | 已做（§8，身份存档按 `accountKey`） | 必须 |
| 每号独立 UA | 否，写死 `Chrome/133.0.0.0` | 否 | 未做（UA 取 `CLIENT_PARAMS`） | 不做：写死同 UA 反而更像真人 |
| 每号独立出口 IP | 否，0 处代理 | 否 | 未做 | 待定，需代理资源 |
| 掉线检测 | 45 秒校验强凭证 Cookie，红了就标红 | 无 | 本轮新增 `doubao-health.ts` | 已做 |
| 崩溃自愈 | 视图崩溃自动重建 | 无 | 已有：失败后换号 + 会话阀 | 已做 |
| 隔离/不隔离清单 | 无（README 未列） | `docs/原理与限制.md` 逐项列明 | 本轮补在 9.2 | 已做 |

### 9.2 共用状态清单（哪些该按号、哪些该共用）

`multi-instance` 最值钱的一页不是它的脚本，是它诚实列出「以下东西不隔离，因为隔离了客户端就不完整」。
我们照同样口径把自己盘一遍：

| 状态 | 位置 | 现状 | 判定 |
| --- | --- | --- | --- |
| 身份 id（`device_id` / `web_id` / `fp`） | `doubao-identities.json` | 按号 | 必须按号（§8） |
| Cookie / 凭证 | `doubao-accounts.json` | 按号 | 必须按号 |
| 熔断与冷却 | 内存 `cooling` / `riskCircuit` | 按号键 | 必须按号 |
| 会话绑定（conversation id） | `doubao-conversation-bindings.json` | 按「对话开头哈希」，跨号共用同名键 | 可共用：键是用户对话，不是账号 |
| 额度窗口 | 内存 | 按号 | 必须按号 |
| 生图缓存目录 | `imageCacheDir()` | **全局单目录** | 可共用：只存本地图片，不上行，不携带账号特征 |
| 浏览器指纹缓存 | `cachedBrowserFingerprint` | 模块级单例 | 需按号（`--fingerprint` 抓多份时才会暴露） |
| 活动台账 | `doubao-activity.json` | 全局，按 `accountId` 记行 | 可共用：观测用途，本来就要横着看 |

**已知未按号的两项**：`cachedBrowserFingerprint`（只有一份指纹时无差别，抓多份就会串）与
`imageCacheDir()`（本地缓存，无上行）。都不在本轮改，因为改了不减少任何一次风控命中。

### 9.3 探活的判据（`src/doubao-health.ts`）

- **只探冷却中的号**。健康的号不需要自证。
- **每号每 5 分钟最多一次**（`PROBE_INTERVAL_MS`），一次最多探 2 个号（`PROBE_BATCH`）——
  探活本身也是这个号发出去的请求，不是免费的。
- **走 `probeAccount`（passport 端点）**，不消耗推理额度，猜错了也不花钱。
- **成功才放行**：清冷却，回轮换；失败保持冷却，`[health]` 记一行。
- **不动风控熔断**：会话活着不代表滑块撤了，这两件事混为一谈就会二次撞墙。
- 关闭开关：`DSH_DOUBAO_HEALTH_PROBE=0`，退回「关 60 秒然后接着猜」。
- 触发点：`pickTurnAccount` 里 `preferAccount` 报「全员冷却」时探一次，再重选；
  不做常驻定时器，不新增空转进程。

### 9.4 2026-12-15 双号同码实测：换号不是万能的

`/admin/pool` 收窄到单号、各打一次真实 chat，结论与假设相反：

| 号 | 身份存档 | 结果 |
| --- | --- | --- |
| 杨梦博 `68f648e1…` | `derived 3219736960264320434` | 710022004，无滑块判定 |
| 用户939262 `36b850a3…` | `derived 8356339664074473` | 710022004，无滑块判定 |

两个号、两套身份、同一个码。**所以「换号」对这个码没有价值**，而错误文案里让人「换用
账号池里的其他账号」是在花一次请求买一个必然的失败。据此改了三处：

1. **裸 710022004 单独成类 `account_limited`**：不换号、冷却 60 秒、不迁移默认号。
   文案改成「其他号实测同样被拦，换号没有用；请等几分钟」。
2. **429 不再判成 `quota_exhausted`**：`quota_exhausted` 的轮换裁决是 `persist: true`，
   于是一次限流会把用户的默认号默默搬走，两个号之间搬两次就成乒乓。429 → `rate_limited`
   （转、不迁移）。真花光额度的表现是裸 710022004，不是 429。
3. **探活只放行它证得了的失败**：护照端点活着只能反驳 `session_dead`，反驳不了
   `account_limited` / `rate_limited`——实测两号都还登录着，但都被限流。若按「探活成功就解除
   冷却」处理，等于把刚压下去的锤击又放出来。冷却现在带原因（`cooldownReason`），
   只有 `session_dead` 进探活名单。

顺带一条运维口径：`/admin/pool` 收窄号池会被重启后回读，测完记得恢复，否则池子里只剩一个号。
