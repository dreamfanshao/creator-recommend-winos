# 单号迁移接口参考

源文档：项目根目录 `ops/server/方法一-登录态迁移.md`。核对日期：2026-11-17。
源码线索：OMG 项目的 `engine/api-server.mjs`、`profile-manager.mjs`、`cloak-core.cjs`、`kernel/cloakbrowser-kernel.mjs`；采集项目的 `server/grow/runner.ts`、`grow.service.ts`、`engine.ts`。

所有占位值在执行时从可信配置取得，不在本文件保存连接凭据。对路径段 email 做 URL 编码；结构化 JSON 序列化请求体，不拼接用户输入到 shell。

| 动作 | 请求 | 核对要点 |
|---|---|---|
| 健康 | GET /health | 只代表引擎可达 |
| 窗口列表 | GET /v1/profiles | 只输出白名单状态字段，核对 email、isOpen、isBusy |
| 导出定义 | POST /v1/environments/export；body `{"emails":["<一个email>"]}` | 响应含秘密；保留整封，核对唯一 environments key、count、missing |
| 导入定义 | POST /v1/environments/import；body `{"data":<整封>}` | 更新已有定义，不能盲目覆盖；检查 results[].ok 和 skipped |
| 指纹 | GET /v1/profiles/<email>/fingerprint | 核对 seed；同 email 加不同 CLOAK_FP_SALT 也可能不同 |
| 打开 | POST /v1/profiles/<email>/open；body `{"exposeEndpoint":true}` | 409 不强制重开；只处理该号 |
| CDP | GET /v1/profiles/<email>/endpoint | browserWSEndpoint 的 localhost 是引擎所在主机 |
| 导出会话 | POST /v1/profiles/<email>/cookies/export | 需已打开；响应 storageState 含 cookies、origins |
| 导入会话 | POST /v1/profiles/<email>/cookies/import；body `{"storageState":<状态>}` | 需已打开；HTTP 成功仍须实测页面和持久化 |
| 关闭 | POST /v1/profiles/<email>/close；body `{}` | 确认实际已关闭，不能只看请求已发送 |
| 标记 | POST /v1/profiles/bulk；body `{"emails":["<一个email>"],"set":{"addTags":["已迁服务器"]}}` | 不会自动隔离采集调度 |

除 health 外需要各自引擎的 Bearer token。从文件在内存中读取，不能直接把值放在可见工具调用或命令参数里。服务器普通用户启动时不要假设数据在 `/root`。

当前 storageState 导出调用 `context.storageState()`；导入保留 cookies、origins，再调用 addCookies 与逐 origin localStorage 写入。不能假设迁移涵盖完整 Chromium 用户目录、IndexedDB、sessionStorage，或彻底替换目标现有状态。

两边任务占用应综合查看：引擎任务状态、采集服务 GET `/api/admin/grow/status?email=...`、GET `/api/admin/grow/rotation` 中的运行和定时信息，并按当前服务响应结构核对。管理员认证与引擎 Bearer token 不通用。不要调用任何 start、stop、rotation/stop 接口作为普通预检；不能证明账号空闲且不会自动重新调度时就跳过。

敏感文件仅用于单次搬迁。采集项目 `.data/grow/<email>/` 是历史和去重进度，不在此 skill 的迁移范围；本 skill 也不部署服务器、修改全局代理链或复制账号库。
