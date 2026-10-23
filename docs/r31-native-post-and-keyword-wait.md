# R31：已实测的关键词等待与原生帖子文案污染问题

**当前正在用冻结R30 dist执行真实collect。此轮先改TS、跑聚焦测试与 --noEmit 类型检查，不要构建/删除dist，等我明确通知再构建。不要修改collect或插入候选。**

R30独立5/5通过。额外只读诊断确认两个现有 WarmupDriver 问题，都是实际复现，不是猜测：

1. `.local-review/keyword-search-observation.json`：正常 `q=tech reviews` 页面能显示24个真实帖子链接；现有driver立即检查tiles并回退，`.local-review/keyword-post-observation.json` 的 `openedKeywordPost=false`。在**同一正常页面等待可见网格**后，`.local-review/keyword-post-wait-observation.json` 的 `openedKeywordPost=true`，实际打开首个帖子DVMjSD5j0nH，原生作者mkbhd。请对正常keyword结果做有上限的可见tiles等待（限制/取消/截止时间检查，不重复reload）。未就绪不能直接判定没有结果。选择和打开真实tile的严格控件条件保留。
2. 同一等待诊断中 `WebWarmupDriver.current().caption` 错把评论混入作者文案，包含Apple/Samsung的他人评论。真实原生文案只有 **Genuinely impressive display feature**。不能用他人评论给作者提供主题依据。

## 已观察到的原生帖子数据

`.local-review/post-shape-observation.json`：正常帖子页面 `/p/DVMjSD5j0nH/` 的
`jsonScript[27].require[0][3][0].__bbox.require[0][3][1].__bbox.result.data.xdt_api__v1__media__shortcode__web_info.items[0]`
含 `code,user,caption,image_versions2,is_paid_partnership,sponsor_tags,...`；user.username 为原生作者，caption.text 为上面那句，存在image_versions2。不能固定脚本/数组下标。
- 原来的帖子弹层video是blob，driver不能从CDN URL推得封面；正常帖子原生数据里实际有image_versions2。旁边的大图可能是评论GIF，不能当视频封面，头像也不能当帖子内容。
- 帖子页面的 articleCount=0、h1s=[]，不能假设都有article/h1。
- 实际数据有organic_tracking_token/logging_info_token等字段：只返回既有WebCandidate/ContentItem需要的公开白名单，不能存或发原始payload/令牌。

## 修复边界

- 使用明确原生root（必要时复用规范化normalizeMedia）读取匹配当前post code的作者、**原生caption**与封面，不递归借用任意user/评论。
- 可扩展被动GraphQL监听识别该明确post root，并加已有页面JSON的有限解析；如果只供warmup使用，避免改变当前collect行为（可显式opt-in）。不主动请求资料/帖子私有API。
- 明确数据缺失时返回unknown/空文案，而不是收集所有span里的评论；不从搜索词、作者名望或评论填补主题。
- 不改变点赞/关注/OTP/限制保护，不降低判图和作者所有权条件。此轮只修数据读取及等待。
- 聚焦测试证明：异步keyword网格可等待；当前post code严格匹配；原生文案无评论；头像/评论GIF不作封面；其他post或用户记录不采信；元数据缺失保持保守；429/取消停止；返回值无追踪令牌。可重用上述公开结构夹具，禁止真实服务器请求或读凭据/.env/.data。

完成聚焦测试与类型检查后写R31结果，**先不构建**。实际采集停止后我会通知构建。无需全量随机压力循环。
