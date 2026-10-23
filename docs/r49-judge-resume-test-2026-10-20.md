# R49 图文送判与断点恢复实测

真实R48任务7311db6c-a890-4230-a88f-b74657b2b2a2于08:04:54Z在送判后失败internal_error。此前训练正常完成11条观察、3次点赞、4次收藏，Explore61条原生记录全部持久化。4次feed_matching调用completed，最后一次约0.7秒后任务失败。旧异常未保留类名/栈，无法确定具体根因；作者点号/正则校验未命中。

Claude处理：对单屏拼图或响应校验失败保留该屏unknown，不强行接受，也不丢弃其它屏；限制、取消、截止和目标关闭仍终止。未知异常增加受控错误类名、server文件位置和quick阶段，禁止原始消息/模型输出/HTML/图片/凭据进入诊断。类名、阶段及AI错误码改为固定允许值，使用合成敏感字符串回归验证。新增采集恢复页面预检，复用现有start=collect逻辑；来源仍要求同任务/同账号/已结束/两小时内/有实际Explore记录，新增当前归属与冷却检查。排队竞争返回null明确account_busy，不写成功审计。

可复现的一个旧失败路径是FeedIntelligence拒绝模型返回未观察到的作者并抛BadRequestException，任务层把它变internal_error；这只是候选原因，不替代真实根因结论。

## 最终冻结与独立验证

开发中曾在Claude反向验证临时破坏diagName时运行独立针对性，7/8，合成敏感字符串测试失败；该非冻结结果不算最终验收。Claude恢复并确认冻结后重新独立运行8/8通过、exit0（.local-review/r49-targeted-independent-frozen.log）。三份类型检查和build由Claude通过，独立编译63个JS与dist逐一相同；冻结runtime-r49共128文件，源码/tests115文件。最终全量r49b-check运行中，未宣称通过；旧r49-check早于审查修改，不计最终版本全量。

08:19:47Z启动冻结runtime-r49，旧服务先正常停止并备份受限数据目录。没有改真实账号状态、计数或原失败记录。

## 页面恢复

08:20:28Z在ego lite同一原任务b3f75339-f384-4367-9ad5-0d4b4fe0eeab中，点击“从采集断点恢复”，选择来源7311db6c。服务端预检61条原生记录、未读0、无记录0，账号los***、warming，有效至10:04:54Z。页面确认后排队，只做已有记录送判与严格核验，不训练、不访问参考主页、不点赞/收藏/关注、不重新滚动或读取已读帖子。

推荐目前仍0/1，等待真实结果。证据：.local-review/r49-ui-resume-preview.json、r49-system-server.log、r49-runtime-manifest.json、r49-source-frozen.json。

## 真实恢复结果

08:21:10Z复用61记录、网格0、未读0，跳过种子和主题训练。08:24:35Z送判完成，61有封面/文案，本轮2位进入主页核验；08:27:29.896Z quick `70c0b657-600b-4e0f-ad3c-011b1da571d8` 正常done。读取2/评估2/合格0。

页面证据：`@passion_ofhenna`（5335粉丝）和`@nikku.s.in`均明确based in India，因US要求正确拒绝。上一轮英国`@thehotblend`保留为历史。本轮没有新internal_error，但业务目标仍0/1，不宣称推荐成功。

最终全量367/367通过、0失败、exit0、544.1秒；三份类型检查通过，冻结源码115文件、runtime128文件均未改变。日志`.local-review/r49-full-check-final.log`。

## 还未完成的候选判断（R50）

通过页面全部分页核对116位候选：feed_rejected41、rule_rejected7、主页rejected3、feed_unknown65。65未知中61位原因为单次AI判图额度未判断，4位为本屏feed_response_rejected而未采用。本轮单屏校验失败处理实际生效，且不能把61位未判当作内容不合格或全部筛完。

已告知Claude优先补齐已有rejudge-feed服务的管理台预检/确认入口：先补判现有真实Explore候选，每批仍24，不再重复养号/采集/互动；随后原有严格主页与国家核验。当前代码保持R49冻结，下一步需先完成剩余候选判断，再评价短期风格与外部资源限制。

证据：`.local-review/r49-ui-final-verdicts.json`、`.local-review/r49-ui-all-candidate-stages.json`。当前没有活跃真实任务，等待R50入口实现后继续页面验收。
