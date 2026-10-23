# 养号与采集限制：来源与实测记录

下表数值都是**参考值**，不是本项目实测的结论。要改，先在实机上验证，把结果记录在本文「本项目实测」一节，再同步修改 `server/domain/warmup-policy.ts` 和对应测试。

## 当前生效的数值（代码）

| 项 | 值 | 位置 |
|---|---|---|
| 阶段 | 第 1–3 天只看；第 4–7 天轻互动；第 8 天起稳定 | `STAGES` |
| 每日会话 | 2 / 2 / 3 | `sessionsPerDay` |
| 每日点赞 | 0 / ≤10 / ≤20，每会话 ≤3，每位作者 1 次 | `likesPerDay`、`likesPerSession` |
| 每日关注 | 0 / ≤2 / ≤5（`WARMUP_FOLLOW_ENABLED=false` 时为 0） | `followsPerDay` |
| 会话时长 | 10–20 分钟随机 | `sessionMinutes` |
| 观看时长 | 8–30 秒随机；主题相关 18–30 秒，其余 8–14 秒 | `WATCH_*` |
| 会话时间 | 代理时区 9:00–23:00 随机，间隔 ≥2 小时；超过 3 小时的漏跑会话跳过，不补跑 | `schedule.ts` |
| 就绪 | 满 `READY_AFTER_DAYS`（7）天，且最近 2 天没有限制 | `isReady` |
| 接口限流（429 / rate_limited） | 立即结束会话并暂停账号；取消强制次日时间锁，明确人工解除后可重试；保留原始证据与密码/验证码计数，调度不自动重试 | R27 用户明确修改策略（2026-10-19） |
| 其他限制后 | 立即结束会话，冷却到代理时区次日 9:00 + 随机 0–3 小时；首登额外验证按账号拒绝规则处理 | `cooldownUntil` |
| 采集 | 每账号每天 ≤ `COLLECT_SESSIONS_PER_DAY`（2）次，每次 ≤25 分钟，每次 AI 判图 ≤24 张卡片 | `handlers.ts` |
| 主动请求 | 被动拦截优先；兜底请求不超过每分钟 4 次 | `pacing.ts` |
| 主页核验 | 每账号每天 ≤ `VERIFY_DAILY_PROFILE_LIMIT`（25）个，间隔 40–90 秒 | `handlers.ts` |
| 比特打开 | 每宿主每天 ≤45 次（免费版上限 50） | `hosts.daily_open_limit` |

## 来源

| 约束 | 来源 |
|---|---|
| 先多看后操作，逐日缓慢加量 | [instagrapi best practices](https://subzeroid.github.io/instagrapi/latest/usage-guide/best-practices/) |
| 遇到 429 / PleaseWait / FeedbackRequired / challenge 不短时间重试 | instagrapi best practices |
| 每账号固定代理，持久化会话与设备 | instagrapi best practices |
| 每次会话设总量上限，达到即结束 | [GramAddict 配置](https://github.com/GramAddict/docs/blob/main/configuration.md) |
| 观看时长随机区间，工作时段随机偏移 | GramAddict `config-examples/config.yml` |
| 按小时、按天设动作峰值 | [InstaPy Quota Supervisor](https://instapy.org/settings/) |
| 采集请求速率 1–4 次/分钟，429 立即停 | easykol-scout-extension `collection-pacing.ts`、`instagram-collection.md` |

不要采用的来源：需要下载并运行可执行文件的 fork，以及多账号刷量类工具。

## 本项目实测

按里程碑填写：日期、账号数、天数、触发次数、调整内容。

- M3 首登：（买 N 个，checkpoint X 个，checkpoint 率 …）
- M4 七天养号：（每账号每日动作量、限制触发次数、触发时所在阶段）
- M5 采集对比：（网页版与 VMOS 同主题的推荐数量、accepted 率、unknown 率）
