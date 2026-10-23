# R29：参考主页读取使用已观察到的正常网页资料，避免额外资料API

R28正在真实复测本人身份。已提前确认 readProfile 无条件调用同一个 GET web_profile_info，下一步参考主页/候选核验仍会卡在此接口。请依据**两次真实只读页面**修复资料读取，不编造API或JSON字段。

## 真实证据

- `.local-review/reference-profile-observation.json`：正常 `/ed.techsource/`，header 文本包含 username、Edgar Oganesyan、1,559 posts、347K followers、2 following、Digital creator、Father/Husband/Gamer/Tech nerd、Unboxings/PC Builds/Setups 等公开资料。
- `.local-review/reference-header-observation.json`：正常 `/booredatwork/`，唯一 header 内 H2 文本正是 `booredatwork`；完整公开 header 包含 Enobong Etteh、3,879 posts、273K followers、1,639 following、Reel creator、Tech YouTuber/gamer 等简介。
- 同 header 有 Options 的 role=button DIV、Follow BUTTON、Message DIV、Similar accounts DIV，以及公开站点/粉丝数/关注数链接；未点击关注。
- 上述正常页面无需我们额外发资料API，也没有429；页面 JSON 仅找到路由参数 username，**没有可验证目标 user 资料对象**，不能把路由参数当资料。

## 最小修复

1. readProfile 使用正常 `URLS.profile(username)` 导航，限制 guard 保持，找唯一可见 header（内部有全字匹配目标 username 的 H2）；URL、标题必须同一目标，不能读侧栏本人/推荐他人/重定向后的其他主页。
2. 按可见 header 构造 `evidenceFor(...,'visible_profile_text')`，保留真实公开文本作为 ui/bio/name/metadata 证据；不用私有API、不伪造未出现的帖子caption/ID/国家/业务地址。ProfileFacts.id 可为 null。
3. 明确标签下的精确整数计数可解析，347K/273K 这类缩写应保留展示文本，不能冒充精确计数（可将 facts.followers 留 null）。简介/类别若不能可靠拆分，保留完整 header 的可见证据即可，不按不可靠位置猜测。
4. 私密/不存在/身份无法核验→skipped/unknown，不触发账号坏号判断，也不回退反复请求已知受限资料API。
5. options.about=true 时仍通过正常页面 Options → About this account 读取真实 Account based in。只读，不关注、不发消息。找不到 country 则 null/unknown，不能根据英语、IP或用户给的参考国家推断。
6. 原 readAboutCountry(...).catch(()=>null) 不应吞掉 RestrictionError；真实429/challenge必须继续上抛，且返回证据前再次 guard。
7. 使用上述真实 header 结构做本地Chrome回归：目标匹配、错误URL/标题、重复header、缩写计数、无资料、私密、About国家读取/未知、真实限制停止、资料API请求为0。不能放宽断言或注入参考账号作为推荐。

只修资料读取，不修改推荐过滤阈值或插入手工候选；后续采集不足我会再提供真实数据。不要读取账号文件/.env/.data/备份，不访问服务器。完成聚焦测试、类型检查和构建，记录R29后冻结。我在实际流程继续读5个参考主页、采集和核验。
