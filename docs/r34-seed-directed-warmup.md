# R34：用户要求先按五个参考博主养号，再采集推荐

> 已被用户后续指示部分取代：当前执行 `docs/r35-quick-single-session.md` 的单会话快速模式，不再以7天或前3天零互动作为快速流程门槛。保留本文件中逐位seed证据和样本持久化修复。旧基线已停止，现在允许检查后构建。

用户最新明确指出：不应只用五个参考博主做过滤，应按他们的共同主题/风格训练账号推荐流，再获取推荐。原skipWarmup测试是链路诊断，不能代表正式流程。

**R33真实verify现已启动，作为养号前基线，尚未退出。当前只允许改TS/新增聚焦测试和 --noEmit 检查，不要构建/删除dist，等我通知真实作业停止。不要访问服务器或凭据/.env/.data。**

## 已确认断点

1. `warmup`在observe阶段完全不生成keyword plan；`runWarmupSession`只有stable才进keyword_search。冷启动账号会在前3天浏览随机首页/明星内容，不能主动引导到五个数码参考博主的共同主题。
2. `warmupPlanTopic`直接清空supportingUsernames，把seed画像降为requested_topic，绕过了VerticalIntelligence.plan的逐位seed支持校验。run已有真实seed_evidence，analyzeSeeds也返回samples，但applySeeds没有保存samples。
3. 当前真实run skipWarmup=true（先前明确用于测试）。后续正式验收必须关闭此开关并回到warming；保留已有候选作基线，不能把它们当养号后推荐。不要在本轮代码里硬编码当前run/account/作者。

## 修复方向

- 保存并传递真实analyzeSeeds.samples，让keyword plan保持shared_seed_content和每个关键词的逐位证据支持；不能清空supportingUsernames冒充无seed任务，不能简单合并五个账号所有简介词。为已有seed_evidence但缺samples的任务提供一次正常分析/补齐路径，不重登、不重新采集已有5个参考主页。
- 从第1天observe起就能进入有证据的keyword_search定向浏览；保持前3天不点赞不关注，保留阶段配额/取消/限制和单次时长。关键词来自真实seed共性，不能硬编码tech reviews或mkbhd等作者。主题内容延长观看、离题快速略过；缺主题证据保持保守。
- 失败不能静默退化为随机浏览后算作“已按参考风格养号”。请返回/记录计划来源、关键词、实际观察量/主题停留量、真实互动确认量、未完成原因，避免声称Instagram算法一定被训练成功。
- readiness不得仅凭日历过去7天就把从未真正完成养号的账号标ready；保留7天默认流程并检查实际养号执行证据。不要通过改起始日期/天数或伪造观测加速就绪。
- 不更改现有判图/主题/国家接受标准；不买新账号/代理；不注入候选。不是要求此会话假装完成7天；先打通并真实运行第1次定向养号，再由常驻控制面按计划继续，完成后再采集验收。

请先完成最小合理实现与聚焦测试，检查真实seed样本的持久化/补齐、observe定向搜索但零互动、无支持样本不冒充shared_seed_content、实际养号证据驱动ready。不要全量随机压力回归。源码完成后说明迁移/现有run如何切回正式流程，**先不要构建**。
