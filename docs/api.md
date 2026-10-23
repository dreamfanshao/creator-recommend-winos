# 外部接口 v1

Base URL 是控制面地址，例如 `https://recommend.example.com`。所有请求都需要带：

```
Authorization: Bearer ck_xxxxxxxx…
```

**每次请求都必须带这个访问密钥**。没带、带错或已吊销，都会返回 `401`，什么也不执行。只有创建任务会花钱（买号、买 IP、AI），它要求密钥带写权限（`runs:write`）；只读的密钥（`runs:read`）只能查询。

## 获取推荐任务（R89，推荐使用）

通过 Instagram 内部接口获取 Explore 或 Reels 推荐里的博主（不过滤）。每个调用方只能看到自己创建的任务。

### 创建：`POST /api/v1/tasks` → `202`

```
Idempotency-Key: order-20261023-001      （可选，也可以放在 body 的 idempotencyKey；同一个值重复提交返回原任务）
```
```json
{"seeds":["natgeo","https://www.instagram.com/nasa/"],"source":"explore","target":1000,"minutes":60,"webhookUrl":"https://内部系统/hook"}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| seeds | 是 | 2–10 个种子博主（用户名或主页链接），用来训练账号 |
| source | 否 | `explore`（默认）或 `reels` |
| target | target / minutes 至少填一个 | 获取人数，1–10000 |
| minutes | 同上 | 获取时长（分钟），1–10080，从第一次开始获取时计时；两个都填时先到为准 |
| webhookUrl | 否 | 任务结束时回调，仅支持 https |
| idempotencyKey | 否 | 8–64 位字母、数字、`_`、`-` |

### 查询：`GET /api/v1/tasks/{taskId}`

```json
{"taskId":"…","state":"collecting","source":"explore","target":1000,"minutes":60,"collected":356,
 "collectStartedAt":"2026-10-23T03:00:00.000Z","elapsedSeconds":742,"message":"…","needsAttention":false,
 "idempotencyKey":"order-20261023-001","webhook":true,"createdAt":"…","updatedAt":"…","finishedAt":null}
```

`state` 只有 6 种：`queued` 排队，`preparing` 准备中（选号、买号、买 IP、登录、训练），`collecting` 获取中，`completed` 完成，`cancelled` 已取消，`failed` 失败。`needsAttention=true` 表示需要人工处理（这时 state 仍是 preparing 或 collecting）。`message` 是给人看的中文说明，不要用它做程序判断。

### 取结果：`GET /api/v1/tasks/{taskId}/creators?limit=500&cursor=…`

```json
{"taskId":"…","state":"collecting","total":356,
 "items":[{"userId":"1234567890","username":"…","profileUrl":"https://www.instagram.com/…/","source":"explore","postUrl":"https://www.instagram.com/p/…/","collectedAt":"…"}],
 "nextCursor":"…","hasMore":false}
```

- 按获取顺序返回，`limit` 为 1–1000，默认 500，没有总数上限。
- `userId` 是博主的 Instagram 数字 ID，采集时从同一份接口数据里读出，不会多发请求。R90 之前采集的博主，或者接口数据里没有 ID 的，值为 `null`。
- 下一页把 `nextCursor` 传给 `cursor`。`hasMore=false` 表示当前已经取完。
- 任务还在获取时，过一会儿用同一个 `nextCursor` 再取，就能拿到新增的博主，不重复也不遗漏。没有新数据时，返回的 `nextCursor` 和传入的一样。

### 列表：`GET /api/v1/tasks?state=collecting,completed&limit=50&cursor=…`

最新的任务排在前面。`state` 可以填多个，用逗号分隔；返回 `{items,nextCursor}`。

### 取消：`POST /api/v1/tasks/{taskId}/cancel`

返回取消后的任务。

### 回调

任务结束时 POST 到 `webhookUrl`，请求头 `x-signature` 是 HMAC 签名，密钥是创建密钥时显示的 webhook 签名密钥。body 格式：

```json
{"event":"run.finished","taskId":"…","taskState":"completed","collected":1000,"creatorsUrl":"/api/v1/tasks/…/creators", "runId":"…","state":"completed","accepted":1000,"resultsUrl":"…"}
```

失败会在 1、5、30 分钟后重试。

### 错误

统一格式 `{"code":"…","message":"…"}`：`unauthorized` 401（密钥问题）、`forbidden` 403（权限不够）、`invalid_input` 400（参数错误，带 `issues`）、`task_not_found` 404、`rate_limited` 429（每个密钥每分钟 30 次）、`too_many_runs` 429（同一个密钥最多 5 个进行中的任务）。

---

以下是旧接口 `/api/v1/runs`，保留兼容，新系统请用上面的 `/api/v1/tasks`。

API Key 在管理台「AI 与接口 → 新建 Key」创建。明文只显示一次；同时还会显示 webhook 签名密钥。

- 权限：`runs:write`（POST）和 `runs:read`（GET）
- 限流：每个 Key 每分钟 30 次；同一个 Key 最多 5 个进行中的任务

## 创建任务

`POST /api/v1/runs`

```json
{
  "request": "找 20 个美国做手机和数码测评的个人博主，不要品牌官方号",
  "country": "US",
  "target": 20,
  "seeds": ["https://www.instagram.com/creator_a/", "https://www.instagram.com/creator_b/"],
  "accountsPerRun": 1,
  "webhookUrl": "https://your.app/hooks/creator",
  "idempotencyKey": "order-20261018-001"
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| request | `request` 与 `seeds` 至少填一个 | 需求描述，3–2000 字 |
| seeds | 同上 | 2–10 个 Instagram 主页链接，用来提取共同主题 |
| country | 否 | ISO2 国家代码。填了之后，结果必须有明确的所在地证据 |
| target | 否 | 1–200，默认 20 |
| accountsPerRun | 否 | 1–3，默认 1 |
| webhookUrl | 否 | 仅支持 https |
| idempotencyKey | 否 | 同一个 Key 重复提交时返回原任务 |

外部接口**不能**跳过养号。新账号要养满 7 天，期间任务状态是 `warming`。

响应 `200`：任务对象，见下节。

## 查询任务

`GET /api/v1/runs/:id`

```json
{
  "id": "…", "state": "warming", "message": "养号中，预计还需 4 天",
  "target": 20, "accepted": 0,
  "profile": {"themeId": "consumer_technology", "themeLabel": "消费电子与数码", "keywords": ["phone review"]},
  "counts": [{"stage": "verify_pending", "verdict": null, "n": 12}],
  "events": [{"at": "…", "step": "warming", "message": "养号中，预计还需 4 天"}],
  "accounts": [{"username": "abc***", "status": "warming"}]
}
```

`state` 取值：`queued` `planning` `acquiring` `waiting_purchase` `provisioning` `logging_in` `warming` `collecting` `verifying` `needs_attention` `completed` `partial` `failed` `cancelled`。

`needs_attention` 表示需要人工处理，`message` 会说明原因，例如缺代理、待确认采购、需求不明确。人工处理后任务自动继续。

## 结果

`GET /api/v1/runs/:id/results?verdict=accepted`

```json
[{"username": "techwithjo", "profile_url": "https://www.instagram.com/techwithjo/", "source": "explore",
  "verdict": "accepted", "reason": "简介与近期帖子均为手机测评，About this account 显示美国",
  "country": "US", "followers": 12000, "evidence_level": "cover_only"}]
```

`verdict` 可选 `accepted`、`rejected`、`unknown`；不传时返回全部候选。

## 取消

`POST /api/v1/runs/:id/cancel`

## Webhook

任务进入 `completed`、`partial`、`failed` 或 `cancelled` 时，系统会回调：

```
POST <webhookUrl>
Content-Type: application/json
X-Signature: sha256=<HMAC-SHA256(webhook 签名密钥, 原始 body) 的 hex>

{"event":"run.finished","runId":"…","state":"completed","accepted":20,"resultsUrl":"/api/v1/runs/…/results"}
```

失败会在 1 分钟、5 分钟、30 分钟后各重试一次。

## 错误

```json
{"code": "invalid_input", "message": "参数格式不正确", "issues": [{"path": "webhookUrl", "message": "webhook 仅支持 https"}]}
```

| HTTP | code | 说明 |
|---|---|---|
| 400 | invalid_input / invalid_seeds | 参数错误 |
| 401 | unauthorized | Key 缺失、无效或已吊销 |
| 403 | forbidden | 缺少权限 |
| 404 | run_not_found | 任务不存在，或不属于这个 Key |
| 429 | rate_limited / too_many_runs | 限流 |
