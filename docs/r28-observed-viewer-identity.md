# R28：真实首页已有强 viewer 身份数据，不必额外请求受限资料 API

R27 已取消 429 强制隔天时间锁；原账号现有会话真实复测仍在 GET api_v1/users 返回 429（没有 Retry-After）。但真实页面已到正常首页并显示内容和本人侧栏，不能把它等同于登录失败。

在不改变账号状态、不改动已有标签页的安全只读诊断中，只打开正常首页，成功读取已加载的 application/json（未调用资料API，未输入凭据，未读取/持久化Cookie值或原始HTML）。脱敏结果 `.local-review/current-viewer-observation.json`。两个真实来源都严格匹配预期 username 与 ds_user_id：

1. `jsonScript[14].require[0][3][0].__bbox.define[356][2].data`：同一 define 行的 `[0]` 确认是 `PolarisViewer`，`.data` 有 `username` 和字符串 `id`；二者匹配目标用户与会话ID。
2. `jsonScript[21].require[0][3][0].__bbox.require[0][3][1].__bbox.result.data.xdt_viewer.user`：对象键正是 `username,id,profile_pic_url`，username/id 同样匹配。

数组下标与 script 序号不能写死；这是实际结构证据，不是猜测字段。

## 最小修复

- verifyOwnIdentity 先 guard，再核验 sessionid + 数字 ds_user_id，并读取**有限、明确的上述 JSON 结构**，识别 PolarisViewer 的 define 行及 xdt_viewer.user。不是递归寻找任意 `{id,username}`，不能把推荐他人/目标主页 user 对象认成本人。
- 明确 viewer 的 username 和 id 必须同时与目标 username、ds_user_id 一致。返回前再 guard，不能在已有429/限制后用缓存数据放行。
- 已识别 viewer 有冲突时停止，不覆盖会话、不发额外身份GET、不备份/采集；没有可验证 viewer 来源时可保留原接口兼容路径（guard先检查），不能只凭Cookie或跳转认定身份。
- 解析要有大小/数量/深度边界；不执行页面 script、不把原始payload、Cookie值或令牌写日志/AI。
- 用真实Chrome本地路由还原上述脱敏结构：两来源分别通过、无额外身份GET；无关user同名字段不采信；username或ID不同/来源冲突停止；预先429仍停止；非法JSON/不符合结构不崩；不写死脚本索引。
- 只修本人身份核验。参考主页 readProfile 也用同一资料接口，我会另行采集真实页面证据；本轮不要为它编造未观察到的字段。

原先 R26 的被动核验撤回是正确的：当时没有真实 viewer 字段证据；现在补齐了上述实测来源。不要读取 accounts.txt/.env/.data/主库备份，不访问服务器。完成聚焦测试、类型检查、构建并记录R28后冻结，避免反复压力循环。我复测真实流程。
