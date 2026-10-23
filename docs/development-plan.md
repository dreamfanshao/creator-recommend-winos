# Creator Recommend WinOS：云服务器版开发文档

版本 v1.0（2026-10-18）。本文是实现依据：代码、测试和运维手册都以本文为准。改设计先改本文。

一句话：**香港服务器只是宿主，账号的身份由比特浏览器每个环境绑定的住宅代理决定。香港机房 IP 永远不用来登录 Instagram。**

---

## 0. 目标与范围

### 0.1 目标

把 `creator-recommend-backend`（VMOS 云手机版）改成云服务器版。不再使用云手机，所有自动化跑在香港 Windows 云服务器（方案写的是阿里云，当前实例为腾讯云 Lighthouse 124.156.141.30）上的比特浏览器里。目标是全流程自动化：

```
买号 → 建环境（绑定住宅代理）→ 首次登录（密码 + 2FA）→ 分阶段养号 → 获取推荐 → 三层过滤 → 低频国家核验 → 交付结果
```

### 0.2 两个入口，一个外部接口

| 入口 | 说明 |
|---|---|
| 管理台「一键开启全流程」 | 管理员输入需求（一句话 + 可选参考主页 + 国家 + 人数），系统自动完成上面全部步骤 |
| 外部接口 `POST /api/v1/runs` | 用 API Key 调用，参数与管理台相同，可选 webhook 回调 |

两个入口创建的是同一种对象 **Run**（一次推荐任务），由同一个编排器推进。

### 0.3 不做的事（红线）

1. 账号登录的出口 IP 只能是环境绑定的住宅代理。每次会话开头用页面访问 IP 查询页，核验出口 IP、国家、时区和语言。任何一项不一致就终止会话，并把代理标为异常。
2. 一个代理只给一个账号用，不换 IP，不轮换。代理到期前续费；续不上就停这个账号。例外见 §6.4：首登就被拒、从未成功登录过的账号，它的代理可以回收给下一个号。
3. 同一账号同一天不在两个环境登录。账号和环境一一绑定，环境重建当天不再登录。
4. 截图、无障碍树、Cookie 和凭据都不落盘、不进日志、不回显。只在内存中使用，持久化一律走 Vault 加密。
5. 旧 `accounts.txt` 里的 sessionid 不导入。新环境只用 `用户名:密码:2FA` 重新登录。
6. 真实购买默认关闭。只有管理员显式开启，并且每单在预算内，才会下单。
7. 遇到 429、Please wait、challenge、checkpoint，立即结束会话，当天不再登录这个账号。不换代理，也不重试。
8. 采集只滚动和读取，不点进候选主页。国家核验需要看主页，放在独立的低频步骤里，每天限量。

---

## 1. 总体架构

```
┌──────────────────────────────── 控制面（本项目，NestJS） ────────────────────────────────┐
│  管理台(React) ─┐                                                                         │
│  外部 API ──────┼─► RunOrchestrator ─► JobQueue/Scheduler ─► AccountSession(会话执行器)   │
│                 │        │                    │                    │                      │
│                 │   Procurement(账号鸭)   WarmupPlanner        CloudPcClient              │
│                 │   AI(Qwen + Skills)     Pacing/Limits         ├ SshTunnel(Bit API)      │
│                 │   PGlite/PostgreSQL     Vault(AES-GCM)        ├ BitBrowserClient        │
│                 │                                               └ CDP 连接池(一环境一连接)│
└─────────────────────────────────────────────────────────────────────┬──────────────────────┘
                                                                      │ SSH 隧道（密钥登录，只转发 127.0.0.1 端口）
                                                                      ▼
                    腾讯云 Lighthouse 香港 2C4G  Windows Server 2025（只允许 22 端口给控制面出口 IP）
                    └─ 比特浏览器 本地 API 127.0.0.1:54345
                         ├─ 环境 A ──SOCKS5──► 美国静态住宅 IP ──► Instagram 账号 A
                         ├─ 环境 B ──SOCKS5──► 美国静态住宅 IP ──► Instagram 账号 B
                         └─ 环境 C ──SOCKS5──► …
```

### 1.1 隧道细节

`/browser/open` 返回的 `ws` 是远端本机地址，例如 `ws://127.0.0.1:61234/devtools/browser/<id>`。端口每次打开都不同。所以需要两类隧道：

- **API 隧道**：常驻一条，本地随机端口 → 远端 `127.0.0.1:54345`。
- **CDP 隧道**：每个打开的环境一条，本地随机端口 → 远端 `127.0.0.1:<ws端口>`。连接时把 ws 地址改写成本地端口。

两类都是独立的 `ssh -N -L` 子进程，参数固定为数组，不经过 shell：`BatchMode=yes`、`StrictHostKeyChecking=yes`、`ExitOnForwardFailure=yes`、`ServerAliveInterval=15`。连续两次 TCP 探测成功才算就绪。进程退出后，下次使用时自动重建。

### 1.2 浏览器生命周期

- 环境建好后**保持打开**，只在服务器重启、或超过同时打开上限时关闭。这样能避开比特免费版每天 50 次打开的上限。
- 打开次数按「主机 + 日期」记账，默认上限 45 次（留 5 次余量）。用完当天就不再打开新环境。
- 同时打开上限按主机配置，2C4G 默认 3 个。超出时按最近最少使用关闭空闲环境，正在执行任务的环境不关。
- CDP 连接放在进程内连接池里，一环境一连接，**从不调用 `browser.close()`**：通过 CDP 连接时它的语义有歧义，可能关掉远端浏览器。关闭环境只用比特 `/browser/close`。
- 每个环境只用一个「工作页」。会话之间工作页停在 `about:blank`，空闲的已打开环境不会继续和 Instagram 通信。出口核验等临时页面用完就关。
- 会话结束时（成功、失败、限制、取消）不再补发任何 Instagram 导航；出口核验失败时，还会通过比特 `/browser/close` 关闭该环境。

### 1.3 技术栈

沿用旧后端：Node 22–24、TypeScript strict、NestJS 11、Playwright 1.64（只用 `connectOverCDP`，不在控制面启动浏览器）、zod 4、PGlite（开发）/ PostgreSQL（生产）、React 19 + antd 5（管理台）、node:test + tsx（测试）。

---

## 2. 目录结构（与代码一致）

```
creator-recommend-winos/
├─ docs/  development-plan.md（本文） windows-host-setup.md api.md limits.md
├─ ops/windows/setup-host.ps1        OpenSSH 只允许密钥登录、只允许转发 127.0.0.1、防火墙只开 22 给控制面
├─ skills/<name>/SKILL.md + examples.json   运行时 AI 技能（§11）
├─ evals/<name>/*.json               技能评测集；evals/reports/ 为评测报告（不入库）
├─ scripts/ setup.ts bit-probe.ts eval.ts export-feedback.ts
├─ server/
│  ├─ main.ts app.module.ts config.ts
│  ├─ core/        db schema security(Vault/会话/签名) errors logger(脱敏) totp util(时区)
│  ├─ infra/       ssh-tunnel  bitbrowser-client  cloud-pc-client(CDP 连接池)  egress(出口核验)
│  ├─ instagram/   selectors restriction human web-page login identity collectors media profile-reader warmup-driver
│  ├─ ai/          qwen-json skills recommendation-rules feed-intelligence feed-composite
│  │               creator-intelligence warmup-intelligence page-recovery profile-evidence
│  ├─ domain/      account-state warmup-policy schedule pacing        （纯函数，全部有单测）
│  ├─ procurement/ account-duck-client account-duck.service
│  ├─ services/    store hosts proxies sessions(会话执行器) handlers(各类浏览器任务)
│  │               warmup-session collect-pipeline jobs runs(编排器) scheduler accounts ai
│  └─ api/         auth(管理会话 / API Key / 错误) controllers(管理接口 / 外部接口)
├─ web/            管理台（React + antd）：全流程 / 账号 / 代理 / 宿主 / 采购 / 任务队列 / AI 与接口
└─ tests/          core infra instagram domain ai orchestrator（node:test）
```

方案中「改动清单」与实现的对应：

| 方案文件 | 实现 |
|---|---|
| cloud-pc-client.ts（SSH 隧道、比特 API、CDP 连接池） | `infra/ssh-tunnel.ts` + `infra/bitbrowser-client.ts` + `infra/cloud-pc-client.ts` |
| instagram-web-ui.ts（读界面、点、滑、输入） | `instagram/web-page.ts`（观察/导航/守卫）+ `instagram/human.ts`（点、滑、输入、观看） |
| qwen-ui.ts 节点坐标改为 boundingBox | `ai/feed-composite.ts` 用 `getBoundingClientRect` 生成 FeedScreen 的精确 bounds |
| instagram-login-preparation.ts（网页登录与 2FA） | `instagram/login.ts` + `instagram/identity.ts` |
| feed-template.ts（网页候选 → FeedScreen） | `instagram/collectors.ts`（解析）+ `ai/feed-composite.ts`（拼图） |
| cloud-lifecycle.ts | 测试阶段不实现；上 ECS 时新增 `infra/ecs-lifecycle.ts` |
| 账号国家校验从代理读取 | `services/proxies.service.ts` 的 `bind()` 把代理的国家/时区/语言写进账号；`infra/egress.ts` 每次会话核验 |

## 3. 复用清单

| 旧模块（creator-recommend-backend） | 新位置 | 处理 |
|---|---|---|
| `security.ts` Vault/会话签名 | `core/security.ts` | 照搬 AES-256-GCM v1 格式，增加 AAD 与版本前缀 v2，兼容读 v1 |
| `qwen-json.ts` | `ai/qwen-json.ts` | 照搬：图片校验、响应限长、用量记录；增加 `skill` 参数拼接技能文本 |
| `recommendation-rules.ts` | `ai/recommendation-rules.ts` | 照搬；新增规则：本人、参考博主、已关注、已处理 |
| `feed-intelligence.ts` | `ai/feed-intelligence.ts` | **逻辑不改**；网页候选通过 `feed-composite.ts` 拼成 FeedScreen 喂进去（§9.4） |
| `creator-intelligence.ts` | `ai/creator-intelligence.ts` | 照搬 parseRequest / analyzeSeeds / filterCandidates / matchProfiles；国家词表增加 `Account based in` 证据 |
| `profile-evidence.ts` 的 `evidenceFor`、`instagramProfileLink`、`validateSeedLinks` | `instagram/profile-reader.ts` | 照搬；数据源从 Android 节点改成网页 `web_profile_info` JSON 与 About this account |
| `vertical-warmup.ts` 的 VerticalIntelligence.plan/judge、runVerticalWarmup 的规则 | `ai/warmup-intelligence.ts` + `services/warmup.ts` | 规则保留（判图后才互动、每会话 ≤3 赞、同作者 1 次、点赞未确认即停、限制即停）；dispatch 改成网页驱动接口；观看时长改成随机 8–30 秒 |
| `totp.ts` | `core/totp.ts` | 照搬 |
| `instagram-totp.ts` 的时序规则 | `instagram/login.ts` | 「提交前现场生成、剩余 <8 秒等下个周期、提交后不重复」保留，Android 节点逻辑丢弃 |
| `account-duck-client.ts` | `procurement/account-duck-client.ts` | 照搬（HTTP 适配器、交付解析） |
| `account-duck.ts` | `procurement/account-duck.service.ts` | 保留报价→下单→核对→入库状态机，默认不真实购买；入库目标从 purchased_accounts 改成 accounts |
| easykol-scout-extension 的 explore_grid / GraphQL 解析 | `instagram/collectors.ts` | 解析函数照搬；数据获取改成「被动拦截页面自己的请求」优先，主动请求兜底（§9.2） |
| creator-recommend-cloudos 的 ssh-tunnel / bitbrowser-client / cdp 改写 / 出口核验 | `infra/*` | 取其思路重写成简化版，去掉 guardian/fencing |
| VMOS、ADB、云手机生命周期、计时采购、代理网页采购 | — | 全部删除 |

---

## 4. 采购与成本（测试规模，3 个账号）

| 项目 | 选择 | 月成本 |
|---|---|---|
| 服务器 | 香港轻量服务器 2C4G Windows Server 2025（方案为阿里云 70 元档；当前实测实例为腾讯云 Lighthouse） | 约 70 元 |
| 指纹浏览器 | 比特浏览器免费版：10 个环境，含本地 API，每天 50 次打开 | 0 |
| 代理 | 每账号一条目标国家静态住宅 IP，SOCKS5 | 30–40 元/条，约 105 元 |
| 账号 | 账号鸭货号 2836（商品 ID 1521721822754662402），¥1.68/个，交付格式 `用户名:密码:2FA`；买 5 个，备 2 个损耗 | 约 9 元 |
| AI | DashScope Qwen（qwen3.7-flash，按量） | 很少 |

合计约 200 元。轻量服务器是包月，测试阶段不做开关机自动化。上量后换成 ECS 按量计费，由 `cloud-lifecycle` 接 StartInstance/StopInstance（本版只留接口，不实现）。

---

## 5. 数据模型

所有表在 `server/core/schema.ts`，用幂等的 `CREATE TABLE IF NOT EXISTS`。敏感列统一以 `_cipher` 结尾，用 Vault 加密。

### 5.1 表

| 表 | 关键列 | 说明 |
|---|---|---|
| `hosts` | id, name, ssh_host, ssh_port, ssh_user, key_path, known_hosts_path, bit_api_port, bit_token_cipher, public_ip, max_open, daily_open_limit, open_tz, status, last_check | Windows 宿主。`public_ip` 用来判断「出口是否掉回机房 IP」 |
| `proxies` | id, label, protocol, endpoint_cipher{host,port,username,password}, country, timezone, locale, exit_ip, exit_verified_at, expires_at, status, account_id UNIQUE, burned | 住宅代理池。状态：`available` `bound` `egress_mismatch` `expired` `retired` |
| `accounts` | id, username UNIQUE, credentials_cipher{username,password,totpSecret}, source, order_id, registration_country, country, timezone, locale, status, status_reason, topic jsonb, topic_key, proxy_id UNIQUE, host_id, bit_profile_id UNIQUE, profile_created_on, warmup_started_at, ready_at, cooldown_until, last_login_at, last_session_at, session_cipher, session_saved_at, ever_logged_in | Instagram 账号（§6） |
| `account_days` | account_id, day, sessions, likes, follows, profile_reads, logins, restricted, plan jsonb | 按「代理时区的日期」记账；PK(account_id, day) |
| `browser_opens` | host_id, day, count | 比特每日打开次数 |
| `runs` | id, source, api_key_id, request jsonb, profile jsonb, state, message, target, accepted, account_ids jsonb, webhook_url, webhook_state, deadline_at, created_at, updated_at, finished_at | 推荐任务（§10） |
| `run_events` | id, run_id, at, level, step, message, data jsonb | 任务时间线，管理台展示 |
| `jobs` | id, kind, account_id, run_id, state, priority, scheduled_at, lease_until, attempts, payload, result, error_code, message, created_at, started_at, finished_at | 浏览器任务队列；一个账号同时只有一个活动任务 |
| `candidates` | id, run_id, username, source, label, caption, cover_url, media_code, media_type, likes, comments, account_id, stage, rule_code, feed_decision jsonb, verify_decision jsonb, country, verdict, reason, created_at, updated_at | 每个 Run 的候选（UNIQUE(run_id, username)） |
| `creator_cache` | username PK, evidence jsonb, followers, is_private, fetched_at | 主页证据缓存（30 天），跨 Run 复用，减少主页读取 |
| `purchase_quotes` / `purchase_orders` | 同旧表 | 账号鸭报价与订单 |
| `ai_calls` | id, run_id, stage, skill, skill_version, model, state, prompt_tokens, completion_tokens, latency_ms, error, schema_issues, created_at | AI 用量与失败原因（不存模型原文） |
| `ai_feedback` | id, candidate_id, run_id, stage, expected, note, created_at | 人工标注，用于技能迭代（§11.4） |
| `api_keys` | id, name, token_hash, prefix, scopes, webhook_secret_cipher, created_at, last_used_at | 外部接口密钥 |
| `settings` | key PK, value jsonb, updated_at | 加密的 Qwen Key、账号鸭会员配置、运行开关 |

### 5.2 唯一性约束对应红线

- `proxies.account_id UNIQUE`、`accounts.proxy_id UNIQUE`：一个代理一个账号。
- `accounts.bit_profile_id UNIQUE`：一个环境一个账号。
- `jobs` 部分唯一索引 `(account_id) WHERE state IN ('queued','running')`：一个账号同一时间只有一个浏览器任务。

---

## 6. 账号状态机

```
            导入/采购入库
                 │
                 ▼
   ┌────────── new ──────────┐   绑定代理 + 创建比特环境
   │                         ▼
   │                   provisioned ──(首次登录任务)──► logging_in
   │                                                    │
   │      ┌──────── 密码错误 / checkpoint / 邮箱或手机验证 / 2FA 被拒
   │      ▼                                             │ 登录成功、本人身份确认、Cookie 已备份
   │ credential_rejected（终态，换下一个号）              ▼
   │                                                 warming（第 1–7 天）
   │                                                    │ 满 7 天且最近 2 天无限制
   │                                                    ▼
   │                                                  ready ◄──┐
   │   任何活跃状态遇到限制 ──► cooling（cooldown_until）──到期──┘（回到原状态）
   │   出口核验失败 ─────────► proxy_lost（人工处理代理）
   │   代理过期 ─────────────► proxy_expired
   └── 管理员停用 ───────────► retired（终态）
```

- `status_reason` 记录具体原因码：`checkpoint`、`email_verification`、`phone_verification`、`incorrect_password`、`totp_rejected`、`suspended`、`rate_limited`、`egress_mismatch` 等。
- `cooling` 期间保存 `status_before_cooling`，到期后自动恢复。
- 首登失败**不重试**：同一凭据只提交一次，2FA 只提交一次。
- 已经成功登录过的账号如果掉线（Cookie 失效），先用 Vault 里备份的 Cookie 恢复。恢复不了才用密码 + 2FA 重新登录，每天最多一次；再失败就转 `credential_rejected`。

### 6.1 账号国家

账号的国家取自绑定代理的 `country`，不再读服务器出口。时区和语言也来自代理（`timezone`、`locale`），创建比特环境时写进指纹配置，会话开头再核验一次。

### 6.2 采购入库的注册国家

管理员在采购配置里填「商家确认的注册国家」。不填就是未知，备货按 50% 损耗计算；和代理国家一致时按 30%（§7）。

### 6.3 主题绑定

账号第一次被某个 Run 使用时，把 Run 的 CreatorProfile 写进 `accounts.topic`，并计算 `topic_key`（themeId）。之后它只服务主题「基本匹配」的 Run：themeId 相同，且双方的排除项互不覆盖（沿用 `matchProfiles` 规则）。养号的关键词也来自这个主题。

### 6.4 代理回收例外

代理绑定的账号首登即被拒（`ever_logged_in=false` 且状态为 `credential_rejected`）时，允许解绑代理并给下一个号用：

- 删除并重建比特环境，指纹换新。
- 新号当天不在这条代理上登录，第二天才首登（避免同一 IP 同一天连续尝试多个号）。
- 配置 `PROXY_REUSE_AFTER_REJECTED_FIRST_LOGIN=true`（默认开）。

成功登录过的账号的代理永不回收。

---

## 7. 流程一：买号

```
Run 需要 N 个账号
  ├─ 先复用：ready 且主题匹配 → warming 且主题匹配 → 无主题的 new/provisioned/warming 账号
  └─ 仍不够：缺口 gap
        spare = ceil(gap × (1 + 损耗率))，损耗率 = 注册国家与代理国家一致 ? 0.3 : 0.5
        检查空闲代理（同国家）≥ gap，不够 → Run 进入 needs_attention「缺少 X 条 US 住宅代理」
        预检报价（R41：在账号鸭所有在售的 Instagram 商品中，选库存足够且单价最低的一个；原货号 2836 只是参与比较的商品之一，不再优先。单价、单笔、每日上限仍然有效）
        ├─ ACCOUNT_DUCK_ALLOW_PURCHASE=false → Run 进入 needs_attention「待确认采购」，管理台显示报价与「确认购买」按钮
        └─ 开启且 AUTO_PURCHASE=true 且在单价/单笔/每日预算内 → 自动下单
        下单后 30 秒一次核对：已支付 → 已发货 → 读取交付 → 解析 用户名:密码:2FA → 加密入库为 accounts(new)
```

- 下单使用幂等键，结果不确定时**只核对、不重发**（沿用旧状态机：`submitting → submitted → paid → fulfilled`，异常为 `uncertain` 或 `needs_review`）。
- 同一时间只允许一个未结束的订单。
- 交付内容整段加密保存。解析失败时进入 `needs_review`，不丢失原文。
- 手工导入：管理台粘贴 `用户名:密码:2FA` 多行，格式规则与交付解析相同。**不接受 sessionid / Cookie 导入。**

---

## 8. 流程二：环境、登录与养号

### 8.1 建环境（provisioning）

1. 从代理池选一条同国家、`available`、未过期、`burned=false` 的代理，在事务里绑定。
2. 可选预检：比特 `/checkagent` 从宿主经代理测一次出口，记录 `exit_ip` 和国家。国家不符就标 `egress_mismatch`，不绑定。
3. 调 `/browser/update` 创建环境：`proxyMethod=2`（自定义）、`proxyType=socks5`、`host/port/proxyUserName/proxyPassword`。`browserFingerPrint` 设 `ostype=PC`、`os=Win32`，关闭「按 IP 自动生成时区/语言」，显式写入代理的 `timezone` 和 `locale`，WebRTC 设为替换模式。额外字段可通过 `BIT_FINGERPRINT_OVERRIDES` 覆盖。
4. 记录 `bit_profile_id` 和 `profile_created_on`（代理时区的日期）。

比特本地 API 的字段名以安装版本为准。里程碑 1 要用 `scripts/bit-probe.ts` 实测并记录到 `docs/windows-host-setup.md`；不一致时只改 `bitbrowser-client.ts` 一处。

### 8.2 会话执行器（AccountSession）

所有浏览器任务（登录、养号、采集、核验）都经过同一个执行器，保证红线检查不会被绕过：

```
1. 前置检查：账号状态允许此任务；不在 cooling；今天未触发限制；宿主今日打开次数有余量
2. CloudPcClient.acquire(host, profile)：已打开则复用连接；未打开则 open（记账）→ CDP 隧道 → connectOverCDP
3. 出口核验（每次会话都做）：
   - 新开临时页访问 EGRESS_PROBE_URL（默认 https://ipinfo.io/json），解析 ip/country/timezone
   - ip ≠ 宿主 public_ip；country = 代理国家；已记录 exit_ip 时 ip 必须相同（静态住宅 IP 不应变化）
   - 工作页里 Intl 时区 = 代理时区，navigator.language 前缀 = 代理语言
   - 任一不符 → 终止；代理标 egress_mismatch；账号标 proxy_lost
4. 挂载限制守卫：监听 instagram.com 响应，429 → 立即中止；页面 URL 含 /challenge /checkpoint → 中止；
   页面文本含 Please wait a few minutes / Try again later / Action blocked / We restrict certain activity /
   suspicious / Confirm it's you → 中止
5. 执行任务体（每一步前调用 guard()，剩余时间不足就收尾）
6. 结束：成功时备份 Cookie（只备份 instagram.com 域，必须含 sessionid）到 accounts.session_cipher；
   更新 account_days；无论成败，工作页都停到 about:blank（不再请求 Instagram）；环境保持打开（出口核验失败除外）
7. 遇限制：account_days.restricted=true，cooldown_until = 代理时区次日 9:00 + 随机 0–3 小时，
   状态转 cooling；checkpoint 类转 credential_rejected（首登）或 cooling + needs_attention（老号）
```

### 8.3 首次登录（login job）

1. 工作页打开 `https://www.instagram.com/accounts/login/`。处理 Cookie 横幅：只点 `Allow all cookies` 或 `Decline optional cookies` 这类白名单按钮。
2. 确认页面上有**唯一且为空**的用户名框和密码框。逐字输入，每字 60–180ms，带随机停顿。点击唯一的 `Log in` 按钮（鼠标移动到按钮内的随机点）。
3. 观察页面转场（≤60 秒，只观察、不重复提交），按优先级判断：
   - 密码错误 → `credential_rejected / incorrect_password`
   - URL 含 `/challenge` 或 `/checkpoint`，或要求邮箱/手机验证 → `credential_rejected / checkpoint`（不重试，换下一个号）
   - 2FA 页面（`input[name="verificationCode"]`）→ 第 4 步
   - 已进入首页 → 第 5 步
4. 2FA：先确认是验证器应用的验证码，而不是短信或 WhatsApp。是短信页面且有「Try another way」时，切到 Authentication app。提交前现场生成 TOTP；剩余有效期 <8 秒就等下一个周期再生成。只提交一次，然后观察结果；被拒 → `credential_rejected / totp_rejected`。
5. 处理登录后的可选弹窗：Save your login info → `Not now`；Turn on notifications → `Not now`。
6. 身份确认：`ds_user_id` Cookie 存在，并且页面内 `GET /api/v1/users/web_profile_info/?username=<本人>` 返回的 id 与 `ds_user_id` 相同，或导航栏「Profile」链接指向 `/<本人>/`。
7. 立即备份 Cookie 到 Vault，`ever_logged_in=true`，状态转 `warming`，`warmup_started_at=今天`。

凭据和验证码不进入 AI 上下文、事件记录或日志。

### 8.4 养号策略（warmup-policy）

`dayIndex` 为 `warmup_started_at` 到今天的天数 + 1，按代理时区计算。

| 阶段 | 天数 | 动作 | 每日上限 | 每会话 |
|---|---|---|---|---|
| observe 只看 | 1–3 | 首页、Explore、Reels 浏览，每次 10–20 分钟 | 2 次会话，0 赞，0 关注 | — |
| light 轻互动 | 4–7 | 浏览 + 点赞 | 2 次会话，赞 ≤10，关注 ≤2 | 赞 ≤3 |
| stable 稳定 | 8+ | 按主题关键词搜索并浏览 | 3 次会话，赞 ≤20，关注 ≤5 | 赞 ≤3，关注 ≤2 |

- **会话时间**：每天在代理时区的 9:00–23:00 随机挑选 N 个开始时间，两次会话间隔至少 2 小时。计划写入 `account_days.plan`，当天固定，便于审计。
- **观看时长**：每条内容随机 8–30 秒（不再固定 12 秒）。与主题关键词匹配的内容偏向 18–30 秒，其余偏向 8–14 秒。这是低成本的「停留信号」，observe 阶段也能塑造推荐，且不调用 AI。
- **点赞**：只对 AI 判定 `matched`（置信度 ≥0.85，画面和文案各自支持主题）的内容点赞。每会话 ≤3 次，同作者 1 次。点赞后 5 秒内没看到 `Unlike`，本会话不再点赞，只继续浏览。
- **关注**：仅 light/stable 阶段，只关注本会话 AI 判定 matched 的作者，并受每日上限约束。开关 `WARMUP_FOLLOW_ENABLED`（默认 true，按方案数值执行），实测有风险时关掉。
- **AI 调用**：只在「准备互动」前判图，并先用标题关键词预筛，控制成本。
- **停止信号**：429、Please wait、challenge、Action Blocked、验证页面 → 立即结束会话，当天不再登录（§8.2 第 7 步）。
- **就绪条件**：dayIndex ≥ 8（满 7 天），且最近 2 天没有限制记录，状态转 `ready`。管理员可对测试 Run 用 `skipWarmup` 跳过（仅管理台可用，外部接口不开放）。
- 这些数值都是参考值，以 `docs/limits.md` 为准。实测后在那里记录，再修改 `domain/warmup-policy.ts` 中的常量和测试。

### 8.5 养号会话流程（WarmupSession）

```
plan = 阶段对应的预算（时长、赞、关注）
surfaces = observe/light: [home, explore, reels] 随机顺序；stable: [keyword_search(关键词 1–2 个), reels, home]
for surface in surfaces（直到时长用完）:
   打开 surface（点击导航栏，不用 URL 跳转；失败再 goto 兜底）
   循环取下一条内容：
     读取当前内容（作者、文案、媒体类型、封面）
     watch(随机时长) —— 期间偶尔小幅滚动/停顿
     若允许互动 且 预筛命中 且 还有点赞额度：AI judge → matched → like →确认 → 可能 follow
     guard()（检查限制、剩余时间）
```

关键词计划由 `VerticalIntelligence.plan`（skill: keyword-plan）根据账号主题生成，2–4 个英文内容搜索词，缓存在 `accounts.topic.plan`。搜索使用 `https://www.instagram.com/explore/search/keyword/?q=<词>`；不可用时退到 `/explore/tags/<词>/`。里程碑 2 需确认网页版当前的搜索落地页。

---

## 9. 流程三：获取推荐并过滤

### 9.1 推荐来源

> **R41 起（快速模式和长期模式都一样）**：候选**只**来自正常打开、空查询的 `/explore/` 推荐网格。
> - 每个网格帖的作者、文案、封面，只取这条帖子自己的原生记录：页面自己发出的 explore_grid 响应，或只读完整加载 `/p/<code>/` 后读到的记录。
> - 每条观测都会立即写入 `explore_observations` 作为断点。
> - 首页、Reels、People、关键词结果和相似账号都**不再**作为候选来源；关键词浏览只用于训练。
> - 核验只看 `source='explore'` 的候选。
>
> 下表是原设计，保留作历史参考。

| 来源 | 网页位置 | 获取方式 | 候选标签 |
|---|---|---|---|
| 首页信息流推荐 | `/` | 被动拦截 `PolarisFeedTimelineRootV2Query`（`xdt_api__v1__feed__timeline__connection`），取 `user.friendship_status.following === false` 的帖子；DOM 中带 `Suggested for you` 的卡片作为补充 | `Suggested for you` |
| Explore 网格 | `/explore/` | 被动拦截 `/api/v1/discover/web/explore_grid/`，路径 `sectional_items[].layout_content.medias[].media` 和 `clips.items[].media` | `Suggested Photo` / `Suggested Video` / `Suggested Reel` |
| Reels 推荐 | `/reels/` | 被动拦截 `PolarisClipsTabDesktopPaginationQuery`（`xdt_api__v1__clips__home__connection_v2`） | `Suggested Reel` |
| 推荐账号 | `/explore/people/` | DOM 读取列表中的用户名、全名、副标题；没有封面 | `people`（跳过封面层，直接进入核验） |

### 9.2 被动拦截优先，主动请求兜底

- 采集会话在页面上像真人一样滚动（`human.scroll`）。`page.on('response')` 读取页面**自己发出**的上述请求的 JSON，用 scout 扩展的解析函数提取媒体。这样不会产生额外请求特征。
- 滚动 3 屏仍未拦截到任何响应时（例如 hydration 首屏已内嵌），先解析页面内嵌的 hydration 脚本（scout 的 `findConnection`）。仍然没有，才在页面内 `fetch` 调用同一端点（scout 的请求头与表单），速率不超过每分钟 4 次（scout 的 `collectionRequestsPerMinute`）。
- 解析出的字段：`username`、`full_name`、`is_verified`、`friendship_status.following`、`code`、`product_type`、`media_type`、`caption.text`、`image_versions2.candidates`（选宽度 ≥320 的最小图）、`like_count`、`comment_count`、`is_paid_partnership`/`sponsor_tags`（作为广告信号）。
- 错误处理沿用 scout：429 → 中止并冷却；challenge → 中止；5xx/超时 → 本来源退避 15/30/60/120 秒，连续 3 次放弃该来源；403 → 结束本次采集。
- **只滚动和读取，不点进候选主页，不点赞、不关注。**

### 9.3 第一层：规则（recommendation-rules）

照搬旧规则：平台号、配置的排除用户名、店铺/官方关键词、Sponsored。新增：

- `self`：本人账号
- `seed`：参考博主
- `following`：本账号已关注的人
- `seen`：本 Run 已处理过的用户名
- `paid_partnership`：媒体带付费合作标记

### 9.4 第二层：图文主题判断（feed-intelligence，不改逻辑）

`FeedIntelligence.filter(profile, screen: FeedScreen)` 需要一张截图，以及每张卡片作者区（headerBounds）和封面区（mediaBounds）的像素坐标。网页候选的处理方法：

1. **取封面**：在工作页内 `fetch(cdnUrl)` → `createImageBitmap` → `OffscreenCanvas` 缩放到最长边 ≤640 → `image/jpeg` data URL。图片流量经代理走，不经控制面。跨域失败时在临时页 `goto(cdnUrl)` 后截图。所有图片只在内存中处理。
2. **拼卡片图**（`feed-composite.ts`）：在同一浏览器的 `about:blank` 临时页里，用 `setContent` 渲染 2×2 卡片网格（每屏最多 4 张）。每张卡片上方是 `@用户名` 作者条（headerBounds），下方是封面（mediaBounds），封面下面列出文案。页面内只用 data URL，没有任何网络请求。截图转成 JPEG。各元素的 `getBoundingClientRect` 就是精确的 bounds。
3. 组成 `FeedScreen {id, screenWidth, screenHeight, imageDataUrl, candidates[{username, profileUrl, observedAt, recommendationLabel, headerBounds, mediaBounds, captionTexts}]}`，原样交给 `FeedIntelligence.filter`。作者识别、封面 OCR、文案归属校验、修正重读这些旧规则全部生效。
4. 默认 `requireCaption=false`：作者已核对，且封面清楚符合主题，即可 accepted；可读的文案只提高证据等级，文案跑题则否决。可在设置中改为严格模式。

### 9.5 第三层：主页核验（creator-intelligence，低频独立步骤）

- 进入核验的候选：第二层 `accepted` 的，以及 `people` 来源的候选（没有封面）。
- **verify 任务**单独排队，不和采集会话混在一起。每账号每天 ≤ `VERIFY_DAILY_PROFILE_LIMIT`（默认 25）个主页，两次读取间隔 40–90 秒随机。
- 读取方式：先查 `creator_cache`（30 天内有效）。未命中时在工作页内请求 `GET /api/v1/users/web_profile_info/?username=<u>`（`X-IG-App-ID: 936619743392459`），取 `full_name`、`biography`、`category_name`、`edge_followed_by.count`、`is_private`、`is_business_account`、`business_address_json`、`external_url`、最近 8 条帖子的文案和 `location.name`。
- **国家证据**：需要明确国家时，再打开主页 → `…` 菜单 → `About this account`，读取 `Account based in <国家>`。这是唯一会打开主页的步骤，只在核验任务里做，作为 `about` 类证据。
- 证据组装成 `ProfileEvidence`，每 ≤15 人一批调用 `CreatorIntelligence.filterCandidates(profile, evidence, {country})`。输出 `accepted / rejected / unknown`。国家必须有明确证据（简介、商业地址、About this account），语言、时区、标签都不算。
- 私密账号、主页不可用 → `unknown`（`private_profile` / `profile_unavailable`）。

### 9.6 结果判定

- `candidates.verdict='accepted'` 的数量 ≥ `target`，Run 完成。
- 每个 accepted 候选输出：用户名、主页链接、来源、发现账号（脱敏）、封面/文案证据摘要、国家与证据、AI 理由、粉丝数。

---

## 10. 全流程编排（RunOrchestrator）

### 10.1 Run 状态机

```
queued → planning → acquiring → (waiting_purchase) → provisioning → logging_in → warming
       → collecting ⇄ verifying → completed
任一步：needs_attention（缺代理/待确认采购/全部账号被拒等，人工处理后自动继续）
终态：completed / partial（到期未满额）/ failed / cancelled
```

| 状态 | 推进条件 | 产生的动作 |
|---|---|---|
| planning | 解析需求得到 CreatorProfile；有参考主页时，等任一已登录账号可用后读主页 → analyzeSeeds | AI：request-parsing / seed analysis |
| acquiring | 分配 `accountsPerRun`（默认 1，最多 3）个账号（§7） | 复用或采购 |
| waiting_purchase | 订单 fulfilled → 账号入库 | 30 秒核对 |
| provisioning | 每个账号都有 bit_profile_id | 建环境 |
| logging_in | 至少 1 个账号 `ever_logged_in` | login job；被拒则回到 acquiring 补号 |
| warming | 至少 1 个分配账号 `ready` | 调度器按计划自动养号 |
| collecting | 本轮采集结束 | collect job（每账号每天 ≤2 次） |
| verifying | 待核验队列清空，或当天核验额度用完 | verify job |
| completed | accepted ≥ target | webhook 回调 |
| partial | 超过 `RUN_MAX_DAYS`（默认 14 天）未满额 | 保留已有结果 |

- 编排器每 15 秒 `advance()` 一次所有活动 Run。advance 是**幂等**的：只根据数据库状态决定下一步，进程重启后自动接续。
- 每次状态变化写 `run_events`，管理台显示时间线。
- 一个账号可以同时服务多个主题匹配的 Run，但浏览器任务仍是串行的。

### 10.2 任务队列与调度器

- `jobs.kind`：`provision`、`login`、`warmup`、`collect`、`verify`、`seed_read`。
- 取任务：`state='queued' AND scheduled_at<=now()`，按 priority、scheduled_at 排序。宿主并发上限默认 2（2C4G），每个账号同时 1 个任务。
- 执行中每 15 秒续租一次（`lease_until`）。进程重启后，租约过期的 running 任务标记为 `failed(interrupted)`，**不自动重放**；登录类任务失败转人工复核。
- 养号排程：每分钟检查一次，为 `warming/ready` 账号生成当天计划。到点且宿主有余量时入队 `warmup`。采集/核验任务优先级高于 ready 账号的保活养号，低于 warming 账号的养号。

### 10.3 外部回调

Run 结束时，如有 `webhookUrl`（仅允许 https）就 POST：

```json
{"event":"run.finished","runId":"…","state":"completed","accepted":20,"resultsUrl":"/api/v1/runs/…/results"}
```

请求头 `X-Signature: sha256=<HMAC(api_key 的 webhook_secret, body)>`。失败按 1/5/30 分钟重试 3 次。

---

## 11. AI 能力与技能（Skills）

### 11.1 调用面

| 阶段 stage | 代码 | 技能目录 | 输入 | 输出 |
|---|---|---|---|---|
| request_parsing | CreatorIntelligence.parseRequest | `skills/request-parsing` | 一句话需求 | country / target / CreatorProfile |
| seed_profile_analysis | analyzeSeeds | `skills/request-parsing` | 参考主页文本证据 | 共同主题画像 |
| feed_matching | FeedIntelligence.filter | `skills/feed-matching` | 卡片拼图 + 文案 | accepted/rejected/unknown + 证据 |
| recommendation_filter | filterCandidates | `skills/creator-verification` | 主页证据 | accepted/rejected/unknown + 国家 |
| vertical_keyword_plan | VerticalIntelligence.plan | `skills/keyword-plan` | 主题画像 | 2–4 个搜索词 |
| vertical_content_matching | VerticalIntelligence.judge | `skills/warmup-judge` | 当前内容封面 + 文案 | matched/off_topic/unknown |
| page_recovery | PageRecovery.decide | `skills/page-recovery` | 脱敏的弹窗/页面摘要 + 可选动作 | 白名单动作之一 |

### 11.2 技能文件格式

```
skills/<name>/
  SKILL.md        frontmatter: name, version, stages[]；正文是给模型的领域准则（可迭代）
  examples.json   [{input, output, note}] 纯文本 few-shot，最多 6 条
```

`SkillRegistry` 启动时加载，按 stage 拼进系统提示：`代码内核心指令（安全不变量，不可被技能覆盖）+ "Domain guidance (vNN)" + 技能正文 + few-shot`。`ai_calls.skill_version` 记录版本，方便对比效果。技能文本也被视为「可信应用配置」，但页面内容永远是不可信证据。

### 11.3 评测（evals）

```
evals/<skill>/*.json   {id, stage, input(含可选 imageDataUrl), expected: {verdict|fields}, tags}
pnpm eval [skill]      用当前配置的 Qwen 跑全部用例，输出准确率、按 verdict 的精确率/召回率、
                       unknown 比例、平均 token；报告写入 evals/reports/<时间>-<skill>.json（不含图片）
```

改技能的流程：先补用例 → 跑基线 → 改 SKILL.md / examples.json → 再跑 → 指标不降才提交，`version +1`。

### 11.4 反馈闭环（「训练」）

- 管理台结果页每个候选都有「判断正确 / 应接受 / 应拒绝」按钮，写入 `ai_feedback`。
- `pnpm skills:export-feedback` 把标注导出为评测用例（文本证据 + AI 封面描述；加 `--with-images` 才导出封面 data URL）。
- 这是 prompt + few-shot + 评测驱动的迭代，**不是模型微调**。积累到几百条后，可以把同一批数据用于 DashScope 微调，但不在本版范围。

### 11.5 页面恢复（page-recovery）

先用确定性处理器处理常见弹窗：保存登录信息、通知、Cookie 横幅、「Not now」。仍是未知页面时，把脱敏摘要交给模型：只含按钮文本、标题和对话框文本，不含输入框值和账号信息。模型只能从白名单中选动作：`click_button(label ∈ 白名单)`、`press_escape`、`go_home`、`wait`、`stop`。执行器再校验目标唯一、可见、未被遮挡。凭据输入、购买、删除、注销永远不在白名单里。

---

## 12. 接口

### 12.1 外部接口（`Authorization: Bearer <API Key>`）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/runs` | 创建 Run：`{request, country?, target?, seeds?, accountsPerRun?, webhookUrl?}` |
| GET | `/api/v1/runs/:id` | 状态、步骤、进度、最近事件 |
| GET | `/api/v1/runs/:id/results?verdict=accepted` | 结果列表 |
| POST | `/api/v1/runs/:id/cancel` | 取消 |

详细字段见 `docs/api.md`。限流：每个 Key 每分钟 30 次；同一 Key 活动 Run ≤5 个。

### 12.2 管理接口（`/api/admin/*`，Cookie 会话）

登录、总览、Runs（创建/一键全流程/取消/确认采购）、账号（列表/导入/停用/解除冷却/重新登录）、代理（增删改/检测）、宿主（增删改/连通性测试）、采购（配置/余额/报价/订单核对）、设置（Qwen Key、开关）、API Key、技能与评测报告、反馈。

---

## 13. 配置项（.env）

| 变量 | 默认 | 说明 |
|---|---|---|
| HOST / PORT | 127.0.0.1 / 3100 | 控制面监听 |
| DB_MODE / DATA_DIR / DATABASE_URL | embedded / .data | 生产必须 postgres |
| ADMIN_USERNAME / ADMIN_PASSWORD | admin / — | 管理台登录 |
| COOKIE_ENCRYPTION_KEY / SESSION_SECRET | — | 64 位 hex，`pnpm setup` 生成 |
| QWEN_BASE_URL / QWEN_MODEL / QWEN_API_KEY | dashscope / qwen3.7-flash / — | AI |
| ACCOUNT_DUCK_USERNAME / PASSWORD | — | 账号鸭会员 |
| ACCOUNT_DUCK_ALLOW_PURCHASE | false | 真实购买总开关 |
| AUTO_PURCHASE | false | 开启后 Run 缺号时自动下单（仍受预算限制） |
| ACCOUNT_DUCK_MAX_UNIT_CENTS / MAX_ORDER_CENTS / MAX_DAILY_CENTS | 168 / 1000 / 1000 | 预算（分） |
| ACCOUNT_DUCK_REGISTRATION_COUNTRY | 空 | 商家确认的注册国家（空 = 未知，按 50% 损耗备货） |
| COLLECT_SESSIONS_PER_DAY | 2 | 每账号每日采集会话上限 |
| EGRESS_PROBE_URL | https://ipinfo.io/json | 出口核验页 |
| BIT_CORE_VERSION | 130 | 比特内核版本 |
| BIT_FINGERPRINT_OVERRIDES | {} | 指纹字段覆盖（JSON） |
| WARMUP_FOLLOW_ENABLED | true | 养号是否关注 |
| READY_AFTER_DAYS | 7 | 养号天数 |
| VERIFY_DAILY_PROFILE_LIMIT | 25 | 每账号每日主页核验上限 |
| RUN_MAX_DAYS | 14 | Run 最长天数 |
| PROXY_REUSE_AFTER_REJECTED_FIRST_LOGIN | true | §6.4 |
| SCHEDULER_ENABLED | true | 关闭后只提供 API，不跑任务（调试用） |

---

## 14. 安全

- Vault：AES-256-GCM，12 字节随机 IV，AAD 为 `winos:v2`。格式 `v2.<iv>.<tag>.<data>`，兼容读旧 v1。
- 加密列：账号凭据、Cookie 备份、代理端点、比特 API Token、账号鸭会员配置与登录态、Qwen Key、webhook 密钥、采购交付原文。
- 日志统一经过 `logger.redact`：不打印 Cookie、Token、密码、TOTP、代理密码、截图、无障碍树、模型原始响应。
- 管理台：scrypt 常量时间比较 + HMAC 签名会话 Cookie（HttpOnly、SameSite=Strict，12 小时）。
- API Key：只存 SHA-256；明文只在创建时显示一次。
- 控制面默认只监听 127.0.0.1，生产用同机 HTTPS 反代。
- Windows 宿主：只开 22 端口，并且只对控制面出口 IP 开放；不开 3389 到公网（需要远程桌面时临时放行本人 IP，用完关闭）；OpenSSH 只允许密钥登录；比特 API 只监听 127.0.0.1。

---

## 15. 测试策略

| 层 | 内容 | 方式 |
|---|---|---|
| 纯逻辑 | 养号策略、会话排程、阶段计算、限流、Run 状态机、规则层、账号状态迁移 | node:test |
| 解析器 | explore_grid / timeline / clips 响应解析，people DOM 解析，web_profile_info → ProfileEvidence，比特响应校验 | 固定 JSON 夹具 |
| 安全 | Vault、会话签名、API Key、日志脱敏、出口核验判定 | node:test |
| 编排 | 用假 CloudPc / 假 AI / 假账号鸭跑完整 Run：缺号 → 采购 → 登录 → 养号就绪 → 采集 → 核验 → 完成；以及被拒补号、缺代理、限制冷却 | node:test |
| 契约 | 比特 API 客户端（假 fetch），SSH 参数 | node:test |
| 实机 | 里程碑 1–6 | 人工 + 记录到 `docs/limits.md` |

---

## 16. 里程碑与验收

| # | 内容 | 验收 |
|---|---|---|
| M1 | 服务器 + 比特手动跑通，人工登录一个不重要的号 | Instagram 网页版在住宅代理上正常；`scripts/bit-probe.ts` 记录 API 实际字段 |
| M2 | 隧道 + CDP 接管，从 Explore 拿到数据，喂给 Qwen 过滤出一批结果 | 管理台「宿主测试」通过；用已登录账号创建一个「跳过养号（仅测试）」任务，在任务详情中看到 feed_matching 结果和 AI 用量 |
| M3 | 买 2 个号，走流程一首登 | 记录 checkpoint 率到 `docs/limits.md` |
| M4 | 2 个号跑 7 天养号 | 统计限制触发次数、每日动作量 |
| M5 | 养好的号跑一次完整采集 + 过滤，与同主题 VMOS 结果对比 | 数量与质量对比表；差距大时只把采集放到网页，养号留在 VMOS |
| M6 | 把机器做成自定义镜像 | 镜像 ID 记入手册；决定加环境还是加机器 |

---

## 17. 已知风险与待实测项

1. 比特本地 API 字段名、`/browser/open` 返回结构、是否需要鉴权头，因版本而异 → M1 实测，只改 `bitbrowser-client.ts`。
2. Instagram GraphQL `doc_id` 会变 → 被动拦截按响应里的根字段识别，不依赖 doc_id；主动兜底请求才用 doc_id，失效时只影响兜底。
3. 网页版关键词搜索落地页、About this account 的入口文案可能变化 → 选择器集中在 `instagram/selectors.ts`，M2/M3 实测。
4. 1.68 元批量号首登 checkpoint 率可能很高 → 按损耗备货；M3 统计后调整损耗率。
5. 2C4G 同时开 3 个环境的内存余量 → M2 观察，必要时把 `max_open` 降到 2。

---

## 18. 实现状态（v1.0）

| 部分 | 状态 |
|---|---|
| 数据模型、账号状态机、加密、日志脱敏 | 已实现，有单测 |
| SSH 隧道、比特 API 客户端、CDP 连接池（复用/LRU 关闭/每日打开配额）、出口核验 | 已实现，用假传输层测试；字段需 M1 实测 |
| 网页登录（密码 + TOTP）、身份核验、Cookie 备份/恢复、限制守卫 | 已实现；转场分类有单测，选择器需 M1–M3 实测 |
| 养号会话（阶段、预算、8–30 秒随机观看、判图后互动、限制即停） | 已实现，规则用假驱动测试；网页驱动选择器需 M2/M4 实测 |
| 推荐采集（被动拦截 explore_grid / timeline / clips，hydration 与主动请求兜底，people 列表） | 已实现，解析器有夹具测试 |
| 三层过滤（规则 → 卡片拼图 + FeedIntelligence → 主页核验 + CreatorIntelligence） | 已实现；流水线用假 AI 测试 |
| 账号鸭采购（默认关闭真实购买、人工确认/自动下单、核对入库） | 已实现，端到端测试用假供应商 |
| 编排器（Run 状态机、任务队列、调度器、webhook） | 已实现；端到端测试覆盖缺代理 → 待确认采购 → 采购 → 建环境 → 登录 → 养号 → 采集 → 核验 → 完成，以及首登被拒自动补号、冷却恢复、取消 |
| 管理台、外部接口 | 已实现，经过本地启动冒烟测试 |
| 技能与评测 | 7 个阶段的技能文件、评测脚本、反馈导出已实现；评测集需随标注持续扩充 |
| 真实环境 | **未验证**：未连接真实宿主，未登录真实账号，未调用真实 Qwen 或账号鸭。按 §16 的里程碑逐项验收 |

### 18.1 2026-10-18 修复（Codex 实测反馈 R1–R8）

见 `docs/claude-fix-results-2026-10-18.md`。要点：会话失败零导航（R4）；时区校验（R1）；代理批量导入逐行报错且协议必须明确（R2/R3）；账号鸭目录页大小上限与回退容错（R5）；采购开关映射（R6）；宿主编辑与比特鉴权头（R7）；`node scripts/check.mjs` 本地检查入口与 lockfile（R8）。
