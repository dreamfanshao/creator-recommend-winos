# R36：真实快速实测发现的两处UI适配错误与有证据续跑

R35真实任务`1a545d79-50f0-461f-b781-dac35f378632`、job`20e2ccb0-283b-4db5-9b68-7c5c03ec575e`已通过合作停止标志正常取消并退出（非强杀），构建现在可以改动。账号/代理/窗口不变。没有新429/密码/OTP。

## 真实证据（只读，不含凭据）

`.local-review/current-candidates-review.json` 的quick事件：五个seed均真实观看，帖子数依次2/2/2/3/2，共11条，停留174/148/166/217/176秒。ed.techsource follow=unconfirmed，其余follow=stopped；similar.state全为empty。没有not_on_seed/没有帖子没打开问题。last_login_at=2026-10-19T07:51:07Z，已远超8分钟。

`.local-review/r36-follow-similar-observation.json`：停止后同一账号只读核对，未再次关注/点赞/收藏：

1. ed.techsource已经真实**Following**：BUTTON.innerText为`Following`，子SVG aria-label=`Down chevron icon`，真实accessible name为 **`Following Down chevron icon`**。旧following正则匹配数为0。属于代码漏认状态，不需要放宽5秒策略。已经关注的不能再点，不可取消重关注。
2. 相似栏生产reader返回empty，但真实外层SECTION/DIV有9位公开推荐账号。更内层标题DIV的text为`Suggested for you\nSee all`，却含**seed自己的/ed.techsource/**链接。旧“最内层且有任意链接”的条件选中了这个标题层，排除seed后就空了。

修复similar的候选容器：只考虑有**至少一个有效、非排除的账号卡片链接**的Suggested for you容器，再在其中取最内层；排除seed/viewer/保留路径。标题层只有seed链接不能胜出。仍不能扫描整个main冒充相似栏，多个符合容器仍拒绝。已经展开时直接读。

注意：实际栏目前是随机人物，**不能因为是相似来源就假定同主题**，仍须严格过滤/核验。

## 复测要尽快，复用真实观看而非重看

- 用户要求短期出结果。已有5个seed共11帖/约15分钟的真实观看和停留都已服务端落盘，本次不要再重复一次14分钟参考观看。
- 请实现最小的**显式运维续跑**：新quick job payload可指定已取消quick job作参考观看来源（不自动续跑）。在服务端验证同account、同run或完全同seed/profile、来源任务确已结束、记录新鲜（例如2小时内）、每位seed已有至少2帖和60秒的真实服务端记录。不能相信客户端随意传“已观看”布尔值。
- 被验证的seed在新会话中仍正常打开主页（真实访问计数不省略）、确认身份/状态并执行未完成的关注和相似栏读取，但跳过重复的2–3帖及固定60秒等待；原已看次数/停留标为**来源复用**，当前新增观看数应为0，不能重复计入。保留正常UI停顿、关注间隔90秒、8分钟门槛及所有限制。
- source run没有候选（停止在topic阶段）。可以在**同一run**人工排新的quick job、明确payload关联原已取消job；workQuick依旧不自动重放。不要删除/改写旧取消job或未确认记录；旧记录与修复后的新确认分开。
- 第一位会先检测already；另外四位仍须真实点击并在5秒内确认。关注总上限仍5；operator会根据只读证据把已迟确认的首位记入真实day计数1（有审计），不当成新关注再点击。点赞/收藏仍总上限3/4。
- 实测累计主页读取已23/25（旧基线17、五位seed5、只读诊断1），没有清零。Codex会仅对这次复测以env把访问预算临时设35，保留全部实际计数；不改变默认25、不忽略真实429、不修改密码或代理。collect仍1/2，新的严格核验空间足够。
- 新会话继续共享seed关键词浏览→采集→严格US主页核验，达到目标1即停。可由你按已完成观看证据缩短定向时长；不是强制重新看满20分钟。

## 测试/构建

聚焦证明：真实accessible name带Down chevron时可确认/识别already；错人header/其他状态不能通过；标题层含seed链接但外层含真实卡片时选对层、不夹入其他main链接；两个真正有效栏仍拒绝；合法来源复用不重复看帖/不虚记当次观看，账号/seed/时效不匹配拒绝，不自动重放、不放宽互动或限制。建议加每位seed完成的进度事件，包含实际follow状态与复用来源，方便实时排查。

只读上述公开证据和源码，不读凭据/.env/.data或访问服务器。聚焦类型/回归/构建后冻结，通知我新的手动续跑payload入口。无需重复全量或未受影响的浏览器回归。
