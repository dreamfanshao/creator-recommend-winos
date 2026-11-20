# 交接：广告归因监控平台（Meta + TikTok）

> 交给 Codex 执行的完整规格。**按 §2 的分段协议逐段推进，每段单独汇报，不要一口气做完。**
> 本文档是唯一事实来源；与仓库里其它文档冲突时以本文档为准。

---

## 0. 要做的产品

品牌方连接自己的 Meta / TikTok 广告账户，勾选若干广告，生成一条**只读监控链接**。
后端定时拉广告平台报表落库，任何人打开链接都看到最新数据并自动刷新；
数据异常（花费涨但 0 单、ROAS 暴跌、同步失败）自动推送到飞书/企微。

**数据只来自两个广告平台**：

- Meta Marketing API（`adsmanager.facebook.com` / `business.facebook.com` 背后的 Graph API）
- TikTok Marketing API（`ads.tiktok.com` 背后的 `business-api.tiktok.com`）

**不接任何购物平台 API**（Shopify / TikTok Shop）。GMV 一律取广告平台的归因口径。

### 这个产品回答的问题

> 这条广告视频（素材）花了多少钱，带回来多少订单和多少成交额？

因为广告平台本身就按 `ad_id` 记录转化，广告与视频素材是一对多关系，
所以「视频 → 销量」= `ad_daily` 按 `creative.video_id` 聚合。整条链路不需要店铺授权。

### 不做什么

- 不做竞品数据（Ad Library 没有销量字段，任何"竞品 GMV 估算"都不要写）
- 不做自然流量归因（只做付费投放口径）
- 不摊分动态创意的组级数据（见 §8 红线 2）

---

## 1. 仓库约定（必读，照抄，不要自创）

| 项 | 约定 |
|---|---|
| `server/core/schema.ts` | 整个 schema 是一个模板字符串，全部幂等 DDL（`CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`）。新表**追加到文件末尾**，不要新建 migrations 目录 |
| `server/services/store.ts` | `Store` 暴露 `query()` / `tx()` / `vault`。所有密钥必须 `store.vault.seal()` 存进 `_cipher` 列，读取用 `store.vault.open()` |
| `server/core/db.ts` | 同时支持 embedded(PGlite) 与 postgres。SQL 两边都要能跑，避免 `CREATE INDEX CONCURRENTLY`、`gen_random_uuid()` 等只在一边可用的写法 |
| `server/core/errors.ts` | `throw new AppError(code, '中文message', httpStatus)` |
| `server/core/logger.ts` | `log.info/warn/error(name, fields)` |
| `server/core/util.ts` | **已有 `dayIn(timezone, at)`**。所有日期计算必须用它，禁止用服务器本地时间 |
| `server/core/security.ts` | `Vault`、`tokenHash`、`signSession`、`equalSecret`、`randomBytes` 等已就绪，直接用 |
| `server/api/auth.ts` | `AuthGuard` 只放行 `/api/health`、`/api/admin/login`、`/api/admin/*`（session cookie）、`/api/v1/*`（Bearer），其余一律 404 |
| `server/app.module.ts` | 参照 `GrowController` / `GrowService` 的注册写法 |
| `server/main.ts` | helmet CSP 里 `frameAncestors: ["'none'"]`；末尾有静态兜底 `express.get(/^\/(?!api\/).*/, ...)` 返回 index.html |
| `web/` | React 19 + antd 5 |
| 测试 | `node:test`，放 `tests/`，用 `new Database('embedded',':memory:')`，参考 `tests/r90-export.test.ts` 开头 |
| 依赖 | 用 Node 内置 `fetch` / `crypto`。**不要新增任何 npm 依赖**（axios、dayjs、chrome-types 等一律不加） |

### UI 硬规范

**界面上不出现灰色解释性小字。**
口径说明、归因窗口、组级广告的解释，全部放 `Tooltip` 或抽屉选项卡。
数据未同步显示 `—`，不显示 `0`。

---

## 2. 分段执行协议（最重要的一节）

按下面五个阶段**顺序**推进。**每完成一个阶段必须停下来汇报**，
得到确认后再开始下一阶段。不要跨阶段提前实现后面的内容。

| 阶段 | 内容 | 验收标准 | 预估 |
|---|---|---|---|
| **P0** | 数据模型 + Meta 拉数 + 管理台连接/选广告 + 链接生成与公开页 | `pnpm typecheck` / `pnpm test` 全绿；本地能生成一条真链接看到数字 | 5–7 天 |
| **P1** | 告警规则 + 飞书推送 + 链接密码/有效期/撤销审计 | 单测覆盖三条默认规则触发与冷却 | 4 天 |
| **P2** | 按 `video_id` 聚合视图 + Spark Ad 回连（`story_id` → 原帖） | 组级广告不被摊分 | 1 周 |
| **P3** | 浏览器插件（侧栏选广告 + 生成链接 + 零授权预览） | 真实 Ads Manager 上能出列表 | 1 周 |
| **P4** | TikTok 接入（报表拉取 + refresh 轮换） | mock 全绿；真账号需等 App 审核 | 2–3 周 |

### 汇报格式（每个阶段结束时给出）

1. 本阶段改动 / 新增的文件清单
2. 每张新表一句话用途
3. `pnpm typecheck` 与 `pnpm test` 的**真实输出尾部**（不要写"通过"，贴输出）
4. 本阶段遗留问题与下一阶段的前置条件

### 为什么必须分段

一次改 30 个文件，出问题时无法定位是哪一层错的。
P0 里的口径错误（尤其是 GMV 去重）会污染后面所有阶段的数据，必须先验收。

---

## 3. 数据模型（P0 建立，追加到 `server/core/schema.ts`）

```sql
-- 广告账户连接
CREATE TABLE IF NOT EXISTS ad_connections(
 id uuid PRIMARY KEY,
 brand_id uuid NOT NULL DEFAULT 'default',
 platform text NOT NULL CHECK(platform IN ('meta','tiktok')),
 external_account_id text NOT NULL,              -- act_123456789 / 7xxxxxxxxxxxxxxxxx
 account_name text NOT NULL DEFAULT '',
 currency text NOT NULL DEFAULT 'USD',
 timezone text NOT NULL DEFAULT 'UTC',
 token_cipher text NOT NULL,
 refresh_token_cipher text,
 token_expires_at timestamptz,
 scopes text[] NOT NULL DEFAULT '{}',
 has_purchase_event boolean,                     -- null = 未探测
 status text NOT NULL DEFAULT 'active'
   CHECK(status IN ('active','expired','revoked','error')),
 last_synced_at timestamptz,
 last_error text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(platform, external_account_id)
);

-- 广告 ↔ 视频资产
CREATE TABLE IF NOT EXISTS ad_creatives(
 connection_id uuid NOT NULL REFERENCES ad_connections(id) ON DELETE CASCADE,
 ad_id text NOT NULL,
 ad_name text NOT NULL DEFAULT '',
 campaign_id text, ad_group_id text,
 video_id text,
 story_id text,                                  -- Meta: effective_object_story_id
 media_key text,                                 -- TikTok: item_id
 landing_url text,
 creative_scope text NOT NULL DEFAULT 'ad'
   CHECK(creative_scope IN ('ad','group','unknown')),
 effective_status text NOT NULL DEFAULT '',
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(connection_id, ad_id)
);

-- 日粒度事实（唯一事实源）
CREATE TABLE IF NOT EXISTS ad_daily(
 connection_id uuid NOT NULL REFERENCES ad_connections(id) ON DELETE CASCADE,
 ad_id text NOT NULL,
 day date NOT NULL,
 spend numeric(14,2) NOT NULL DEFAULT 0,
 impressions bigint NOT NULL DEFAULT 0,
 inline_link_clicks bigint NOT NULL DEFAULT 0,
 thruplay bigint NOT NULL DEFAULT 0,
 video_p100 bigint NOT NULL DEFAULT 0,
 purchases integer NOT NULL DEFAULT 0,
 purchase_value numeric(14,2) NOT NULL DEFAULT 0,
 currency text NOT NULL,
 contract text NOT NULL DEFAULT 'insights_v1',   -- insights_v1 = Meta 7d_click+1d_view
 ingested_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(connection_id, ad_id, day)
);
CREATE INDEX IF NOT EXISTS ad_daily_conn_day ON ad_daily(connection_id, day);

-- 监控链接
CREATE TABLE IF NOT EXISTS watch_links(
 id uuid PRIMARY KEY,
 slug text NOT NULL UNIQUE,                      -- 22 位 base62，对外唯一凭证
 brand_id uuid NOT NULL DEFAULT 'default',
 connection_id uuid NOT NULL REFERENCES ad_connections(id) ON DELETE CASCADE,
 title text NOT NULL DEFAULT '',
 scope text NOT NULL DEFAULT 'ads' CHECK(scope IN ('ads','video','account')),
 ad_ids text[] NOT NULL DEFAULT '{}',
 video_id text,
 date_preset text NOT NULL DEFAULT 'last_30d',
 metrics text[] NOT NULL DEFAULT ARRAY['spend','purchases','purchase_value','roas'],
 password_hash text, password_salt text,
 allow_origins text[] NOT NULL DEFAULT '{}',
 expires_at timestamptz,
 revoked_at timestamptz,
 view_count integer NOT NULL DEFAULT 0,
 last_viewed_at timestamptz,
 last_viewer_hash text,
 created_by text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS watch_links_conn ON watch_links(connection_id);

-- 告警规则（P1 建立）
CREATE TABLE IF NOT EXISTS alert_rules(
 id uuid PRIMARY KEY,
 watch_link_id uuid NOT NULL REFERENCES watch_links(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('spend_no_order','roas_drop','sync_failed')),
 params jsonb NOT NULL DEFAULT '{}',
 channel text NOT NULL DEFAULT 'feishu' CHECK(channel IN ('feishu','wecom','webhook','email')),
 target_cipher text NOT NULL,                    -- webhook URL 加密存
 cooldown_minutes integer NOT NULL DEFAULT 720,
 enabled boolean NOT NULL DEFAULT true,
 last_fired_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);

-- 告警发送记录（去重与审计，P1 建立）
CREATE TABLE IF NOT EXISTS alert_events(
 id uuid PRIMARY KEY,
 rule_id uuid NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
 fired_at timestamptz NOT NULL DEFAULT now(),
 dedupe_key text NOT NULL,
 payload jsonb NOT NULL DEFAULT '{}',
 delivered boolean NOT NULL DEFAULT false,
 error text NOT NULL DEFAULT '',
 UNIQUE(rule_id, dedupe_key)
);
```

---

## 4. P0 —— Meta 拉数 + 链接

### 4.1 `server/config.ts` 新增

```ts
meta: {
  appId: process.env.META_APP_ID ?? '',
  appSecret: process.env.META_APP_SECRET ?? '',
  redirectUri: process.env.META_REDIRECT_URI ?? '',
  graphVersion: process.env.META_GRAPH_VERSION ?? 'v23.0',
  enabled: bool('META_ENABLED', false),
},
attribution: {
  publicBaseUrl: process.env.ATTRIBUTION_PUBLIC_BASE_URL ?? '',
  syncEnabled: bool('ATTRIBUTION_SYNC_ENABLED', true),
  pollMinutes: num('ATTRIBUTION_POLL_MINUTES', 30),
  linkDefaultTtlDays: num('ATTRIBUTION_LINK_TTL_DAYS', 90),
},
```

同步在 `.env.example` 补上这些键与用途说明。
允许给 `validateConfig()` 增加**可选**校验（如 `META_REDIRECT_URI` 存在时必须是 https），
**不要改动现有断言**。

### 4.2 `server/attribution/meta.client.ts`

纯 HTTP 客户端，无业务逻辑。导出接口 `MetaClient`，用 `META_CLIENT` 注入 token，
便于测试替换假实现。

| 方法 | 说明 |
|---|---|
| `authorizeUrl(state)` | `https://www.facebook.com/{version}/dialog/oauth`，scope `ads_read`，`response_type=code` |
| `exchangeCode(code)` | → `{accessToken, expiresIn}` |
| `refreshLongLived(token)` | `fb_exchange_token`，换 60 天长期 token |
| `listAdAccounts(token)` | `/me/adaccounts?fields=id,account_id,name,currency,timezone_name,account_status` |
| `listAds(token, actId)` | 分页；`fields=id,name,status,effective_status,campaign_id,adset_id,creative{id,video_id,effective_object_story_id,object_story_id,link_destination_display_url}` |
| `detectPurchaseEvent(token, actId)` | 短窗口探 `offsite_conversion.fb_pixel_purchase` / `omni_purchase` 是否出现。探不到返回 `null`（未探测），不要猜 |
| `fetchInsights(token, actId, {since, until})` | 见下 |

**`fetchInsights` 要求**

- `level=ad`，`time_increment=1`
- `fields=ad_id,spend,impressions,inline_link_clicks,actions,action_values,video_thruplay_watched_actions,video_p100_watched_actions`
- **必须固定带 `action_attribution_windows=['7d_click','1d_view']`**
- 区间 > 7 天时走异步报表：
  `POST /act_x/insights`（拿 `report_run_id`）→ 轮询 `GET /{report_run_id}`
  直到 `async_status === 'Job Completed'` → `GET /{report_run_id}/insights` 分页取
- 读响应头 `x-business-use-case-usage`，任一 `call_count` / `total_cputime` 超 70
  就指数退避，最多 4 次（1s / 2s / 4s / 8s）
- 进程内全局并发信号量，**最大 2**

**去重函数（必须独立成模块 + 单测）**

```ts
export function pickPurchase(
  actions?: {action_type: string; value: string}[],
  actionValues?: {action_type: string; value: string}[],
): {purchases: number; value: number};
```

规则：**只取 `omni_purchase`；没有它才回退 `purchase`；两者都无则 0。
绝不把多个 action_type 相加**（相加会让 GMV 直接翻倍）。
`action_values` 用同一套 key 取金额。

### 4.3 `server/attribution/insights.service.ts`

| 方法 | 行为 |
|---|---|
| `connect(input)` | Meta 接受 `{accessToken}`（System User 长期 token）或 `{code}`（OAuth）。调 `listAdAccounts` 校验可读，`detectPurchaseEvent` 探测，整体 `vault.seal` 落库。`currency` / `timezone` 取自**账户节点**，不是服务器本地 |
| `syncConnection(id, {since, until})` | 先 upsert `ad_creatives`；再 upsert `ad_daily`（**覆盖写入，不是增量插入**）。一条 ad 的 creative 挂多个 video 时 `creative_scope='group'` |
| `aggregate({connectionId, adIds?, videoId?, since, until})` | 见下 |
| `ensureFreshness(connectionId, range)` | 目标区间最新一天 `ingested_at` 早于 `pollMinutes*2` 且最近同步失败过 → 返回 `not_synced` |

**`aggregate` 返回结构**

```ts
{
  as_of: string,
  currency: string,
  timezone: string,
  data_status: 'ok' | 'no_purchase_event' | 'not_synced' | 'partial',
  totals: {spend, purchases, purchaseValue, roas},
  rows: [{
    key, label, adIds, videoId, creativeScope,
    spend, purchases, purchaseValue, roas, impressions, inlineLinkClicks,
  }],
}
```

- 按 `video_id` 聚合时，`creative_scope='group'` 的行**原样透出，绝不摊分到单条视频**
- `roas = purchaseValue / spend`，`spend = 0` 时返回 `null`，**不要返回 Infinity**
- 日期一律 `dayIn(connection.timezone)` 计算"今天 / 昨天"

### 4.4 `server/attribution/link.service.ts`

- `create(input)` / `get(slug)` / `revoke(id)` / `list()`
- slug：22 位 base62（`randomBytes`），DB 唯一约束 + 冲突重试 3 次
- 创建时**必须校验 `ad_ids` 都属于该 connection**（防越权拼 id 读到别人账户数据）
- 密码：`scryptSync(password, salt, 32)`，salt 每次随机 16 字节，校验用 `timingSafeEqual`
- `last_viewer_hash = sha256(ip + salt)`，**不存明文 IP**
- 访问计数与 `last_viewed_at` 异步更新，失败不影响响应

### 4.5 `server/attribution/attribution.controller.ts`

**(a) `@Controller('api/admin/attribution')`** —— 自动被 AuthGuard 保护，不要改 guard 的 admin 分支

```
POST   connections
GET    connections
DELETE connections/:id
POST   connections/:id/sync
GET    connections/:id/ads
GET    connections/:id/insights?since&until&video&adIds
POST   links
GET    links
POST   links/:id/revoke
```

**(b) `@Controller('api/public/links')`** —— 公开只读

```
GET  :slug            → 看板数据 JSON
POST :slug/unlock     → {password} 换一次 5 分钟有效的 httpOnly cookie
```

- 校验顺序：slug 存在 → 未 `revoked_at` → 未过期 → 有密码则校验
- 响应头：`X-Robots-Tag: noindex, nofollow`、`Cache-Control: no-store`
- 不存在 / 已撤销 / 已过期返回 **410 + 明确 code**，不要 500、不要白屏

**(c) 三个必须改的地方（每处写注释说明原因）**

1. `AuthGuard.canActivate` 的放行列表加 `/api/public/` 前缀
2. `main.ts` 静态兜底正则从 `(?!api\/)` 改成 `(?!api\/|l\/)` ——
   否则未来的 `/l/:slug` 会被吞成 index.html
3. `main.ts` 的 helmet CSP 对公开链接路径单独处理：
   `frameAncestors` 依据 `watch_links.allow_origins` 动态给值（默认 `'none'`），
   **其余路由保持现状，不要放宽全局 CSP**

### 4.6 `server/attribution/sync.job.ts`

挂进现有 `SchedulerService`（用它已有的 `every(...)`，**不要新建独立定时器**）：

| 时机 | 范围 | 目的 |
|---|---|---|
| 每 `pollMinutes`（默认 30） | 今天 + 昨天 | 让链接看起来是活的 |
| 每日 03:20（按连接自身 timezone） | 近 7 天，覆盖写入 | 吃掉归因回溯 |
| 每日 04:10 | 近 30 天 | 对账修正 |

- 连接之间串行；单连接失败写 `last_error` + `log.warn`，不影响其他连接
- `attribution.syncEnabled = false` 时整体跳过（测试友好）
- Meta 长期 token 每 45 天刷新一次；刷新失败 → `status='expired'`

### 4.7 `server/app.module.ts`

注册 `MetaClient` / `InsightsService` / `LinkService` / 两个 Controller，
仿照 `GrowController` + `GrowService` 的写法。
`SchedulerService` 的构造注入用 `@Optional()`，避免测试环境里定时器启动。

### 4.8 P0 前端（`web/`）

1. **「广告投放」管理页**
   - 连接卡片（Meta），未连接时是连接入口
   - 连接详情：账户名、币种、时区、`has_purchase_event` 状态、最近同步时间
   - 广告选择器：搜索 + 多选 + 按 campaign 分组
   - 生成链接：日期范围、指标勾选、有效期（默认 90 天）、是否设密码、是否允许嵌入

2. **链接列表**
   - 复制、撤销、最近访问时间、访问次数
   - 撤销后显示明确状态，不是空行

3. **公开看板页**
   - 顶部四格：花费 / 订单 / GMV / ROAS
   - 表格：按视频或按广告，支持切换
   - 每 60 秒自动重拉，页面显示 `更新于 HH:mm`
   - `data_status !== 'ok'` 时用状态点 + Tooltip 表达
   - 有密码时先出解锁输入
   - `?embed=1` 出无壳版本

### 4.9 P0 测试 `tests/r92-attribution.test.ts`

1. `pickPurchase`：同时存在 `omni_purchase` 与 `purchase` 时只取前者，不求和
2. `syncConnection` 幂等：同一份数据同步两次，行数不变、值被覆盖
3. 建连接 → 建链接 → `GET /api/public/links/:slug` 返回正确 totals
4. 撤销后访问返回明确错误（不是 500）
5. 过期链接同样被拒
6. `creative_scope='group'` 的广告按 video 聚合时不被摊分
7. 创建链接时传入不属于该连接的 `ad_id` 被拒绝（越权）

**测试里 `MetaClient` 必须注入假实现，不得发真实网络请求。**

---

## 5. P1 —— 告警

### 5.1 `server/attribution/alert.service.ts`

三条默认规则：

| kind | 条件 |
|---|---|
| `spend_no_order` | 24h `spend >= params.spendGte` 且 `purchases = 0` |
| `roas_drop` | 与上一个同长度窗口比，`roas` 跌幅 `>= params.dropPct`（默认 40%），且当前窗口 `spend >= params.minSpend`（避免小样本噪音） |
| `sync_failed` | 连接连续 2 次同步失败，或 token 失效（发给管理员，不是看板访客） |

- 去重用 `alert_events(rule_id, dedupe_key)` 唯一约束，
  `dedupe_key = kind + 窗口日期 + 关键阈值`
- 冷却期 `cooldown_minutes`（默认 720）内不重复推
- 飞书 webhook：`POST {url}`，body `{msg_type:'text', content:{text}}`
- 推送失败写 `alert_events.error`，重试不超过 3 次
- webhook URL 必须 `vault.seal()` 存 `target_cipher`，日志里只打 `rule_id`

### 5.2 控制器

```
POST   links/:id/alerts
DELETE alerts/:id
```

### 5.3 测试 `tests/r93-attribution-alerts.test.ts`

1. `spend_no_order` 触发与冷却期抑制
2. `roas_drop` 在小花费样本下不触发
3. `dedupe_key` 相同不重复推送

---

## 6. P2 —— 按视频聚合 + Spark Ad 回连

- 新增视图：按 `video_id` 聚合 `ad_daily`，输出 `{videoId, adIds[], spend, purchases, purchaseValue, roas}`，对金额高的加排序
- Spark Ad 回连：用 `ad_creatives.story_id`（`effective_object_story_id`）反查原始帖子 id，
  写入 `ad_creatives.media_key`，与仓库里已有的 IG 采集数据关联
- **组级广告（`creative_scope='group'`）在视频视图里单独成行，label 标明"素材组"，不摊分**
- 前端在视频行加一列可展开：自然流量 vs 付费投放（有 IG 数据的才显示）

---

## 7. P3 —— 浏览器插件

目录 `extension/`，用现有 `vite` 构建（不加新依赖），产物可直接"加载已解压的扩展程序"。

```
extension/
  manifest.json
  vite.config.ts
  src/
    background.ts      # 消息中转、调用自家后端、生成链接
    page-bridge.ts     # 注入页面主世界，hook fetch
    content.ts         # side panel 消息桥
    sidepanel.tsx      # 侧栏 UI：账户 → 广告列表 → 勾选 → 预览 → 生成
  public/sidepanel.html
```

权限收窄，**禁止 `all_urls`**：

```json
{
  "manifest_version": 3,
  "permissions": ["storage", "sidePanel", "scripting"],
  "host_permissions": [
    "https://business.facebook.com/*",
    "https://adsmanager.facebook.com/*",
    "https://ads.tiktok.com/*",
    "https://<your-domain>/*"
  ]
}
```

**核心原则：不解析 DOM。**
Ads Manager 是 React + 混淆类名，DOM 选择器两周就断。

```ts
// page-bridge.ts，注入 MAIN world
const origFetch = window.fetch;
window.fetch = async (...args) => {
  const res = await origFetch(...args);
  if (String(args[0]).includes('/api/graphql')) {
    res.clone().json()
      .then(j => window.postMessage({__src: 'adslens', payload: j}, '*'))
      .catch(() => {});
  }
  return res;
};
```

- 侧栏的广告列表全部来自这里，勾选也发生在侧栏
- 插件**不是数据通道**，只传 `{actId, adIds, platform}` 给后端
- 唯一的例外是「零授权预览」：生成链接前用页面同源请求拉一次近 7 天数据，
  先在侧栏给用户看数字再决定连不连。这段要能整体关掉（`previewEnabled` 开关），
  断了不影响主流程
- DOM 注入（列表每行加一列 GMV）作为可选增强，坏了不影响任何功能

---

## 8. P4 —— TikTok

### 8.1 `server/attribution/tiktok.client.ts`

| 方法 | 说明 |
|---|---|
| `authorizeUrl(state)` | `https://business-api.tiktok.com/portal/auth?app_id=&state=&redirect_uri=` |
| `exchangeCode(authCode)` | `POST {base}/oauth2/access_token/` |
| `refresh(refreshToken)` | `POST {base}/oauth2/refresh_token/`。**每次刷新都签发新的 refresh_token，必须原子替换** |
| `listAdvertisers(token)` | `GET {base}/oauth2/advertiser/get/` |
| `listAds(token, advertiserId)` | `GET {base}/ad/get/` |
| `probeMetrics(token, advertiserId)` | 见下 |
| `fetchReport(token, advertiserId, {since, until})` | `GET {base}/report/integrated/get/`，`data_level=AUCTION_AD`，`dimensions=["ad_id","stat_time_day"]`，`report_type=BASIC`，`page_size=200` 分页 |

**指标名必须先探测再写死。**
TikTok 的 GMV 相关字段在不同账号/版本上有差异
（`complete_payment` / `total_complete_payment` / `complete_payment_roas` 等）。
`probeMetrics` 先用一个短窗口请求一次，读返回 `metrics` 的实际键名并落库，
后续按探测结果拼 metrics。**不允许照文档猜字段名。**

- 错误码 `40100` 系列为鉴权失效 → 触发 token 刷新流程
- 频率限制：单 advertiser 串行，全局并发 1

### 8.2 原子刷新（关键）

TikTok 的 `refresh_token` 是一次性的。刷新必须：

1. 在一把进程内互斥锁内执行
2. 在同一个 `tx()` 里先写入新的 `refresh_token_cipher` 再更新 `token_expires_at`
3. 并发刷新只允许成功一次，其余等待结果

否则第二次刷新会拿着已失效的旧 token，直接把连接搞掉线。

### 8.3 测试 `tests/r94-tiktok.test.ts`

1. `refresh` 后旧 refresh_token 不可再用，新值已落库
2. 并发两次 refresh 只成功一次（验证互斥生效）

---

## 9. 红线（违反任意一条即为不合格）

1. **GMV 绝不跨 action_type 求和。** 只取 `omni_purchase`，回退 `purchase`
2. **动态创意不虚构单条视频数据。** `creative_scope='group'` 必须原样透出组级数字
3. **不增量插入 `ad_daily`**，必须 upsert 覆盖
4. **不用服务器本地时间算日期**，一律 `dayIn(connection.timezone)`
5. **token 不进日志、不进错误消息、不进响应体**，一律 `_cipher`
6. **不改现有模块行为**：只追加表、追加 provider、追加 guard 放行前缀
7. **不新增 npm 依赖**
8. **插件不用 `all_urls`，不解析 Ads Manager 的 DOM 结构做数据源**
9. **公开路由只有 GET**（除 `:slug/unlock`），且必须校验 ad 归属
10. **TikTok 指标名先探测再写死**，不照文档猜
11. **UI 不加灰色解释性小字**
12. **不做竞品数据**：Ad Library 没有销量字段，任何"竞品 GMV 估算"都不要写
13. **拿不到就是 0 / null**，不要为了凑数字改口径。响应里必须带 `data_status`

---

## 10. 完成标准

```bash
pnpm typecheck
pnpm test
pnpm build
```

三个都通过才算完成。

### 另外写 `docs/attribution.md`

- 如何在 Meta Business Settings 创建只读 System User 并生成长期 token
- 如何拿到 `act_id`
- 本地跑通一次同步的步骤（含手动粘贴 token 的方式）
- TikTok App 申请流程与沙箱限制
- 口径说明：`omni_purchase` 去重、`7d_click + 1d_view`、组级广告不拆、
  GMV 为转化时刻毛额（不含退款）

### 每阶段汇报必须包含

1. 改动 / 新增文件清单
2. 每张新表一句话用途
3. `pnpm typecheck` 与 `pnpm test` 的真实输出尾部
4. 仍需人工完成的外部步骤（Meta App 审核、System User 配置、TikTok App 审核）
5. 已知限制与未实现项

---

## 11. 可以并行开始的人工步骤

这两件事不占代码时间，但决定 P4 能否按期上线，建议现在就启动：

- **TikTok for Business 的 App 申请**：需要企业资质，过审约 2–3 个工作日，未过审只有沙箱 advertiser
- **Meta App 创建**：配置 `ads_read` 权限，准备好重定向 URI
