# 交接给 Codex：养号采集（grow）模块

交接日期：2026-11-15。到这一天为止，这个模块由 Claude 开发和维护。下面写的是接手时需要知道的事实和规矩。功能设计和历史决策见 [grow.md](grow.md)，本文不重复。

## 1. 当前状态（2026-11-15 08:30 UTC）

- 所有改动都已上线到正在运行的服务，没有半成品。
- 当前没有窗口在跑：`.data/grow/*/live-run.json` 一个都没有。也没有定时轮动：`_rotations/scheduled.json` 不存在。
- 测试 `tests/r120-grow.test.ts` 共 13 项，全部通过。`tsconfig.server.json`、`tsconfig.json`、`tsconfig.tests.json` 三套类型检查都通过。
- git：`main` 上只有一个 `Initial commit`，其余几十个文件都是未提交改动（含 grow 以外的模块）。用户没要求过提交，**不要自行 commit**。
- 最近两次轮动（`_rotations/1794693604603.json`、`1794724951407.json`）大量失败。原因是 Surge 出口节点故障，处理见第 7 节。

## 2. 运行环境（这台 Mac）

| 组件 | 位置 / 端口 | 说明 |
|---|---|---|
| API | `127.0.0.1:3100`，进程是 `tsx watch server/main.ts` | 保存任何被它 import 的 server 文件都会自动重启，**正在跑的养号/轮动会全部中断** |
| 管理页面 | vite，`127.0.0.1:5174`（不是 5173），root 是 `web/` | 只改 `web/` 不会重启 API |
| 指纹浏览器引擎 | `127.0.0.1:50327`，目录 `~/Developer/omggrow/omggrow-ai-browser-v1.0.13/engine` | 令牌文件 `engine/data/cloak-api-token`，只能由程序读，不要打印 |
| Surge | 增强模式；HTTP `8888`、SOCKS5 `6152`（2026-11-15 起两份配置统一用这套端口，统一前自定义配置是 HTTP 6152 / SOCKS5 6153） | 引擎代理链：浏览器 → Surge HTTP 端口（引擎 `settings.json` 的 `systemProxyOverride`）→ 各窗口住宅代理 → Instagram。Surge 有两份配置：公司托管的 `surge-user-wangfeifan`（不要改）和自定义的 `wangfeifan-static`；端口统一的脚本是 `/Users/jike/surge-ports-fix/apply.sh` |
| Node | `/Users/jike/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node` | PATH 里没有 node / npm / pnpm |

- `node_modules` 是指向 `../creator-recommend-backend/node_modules` 的软链接。工具用 `node node_modules/<pkg>/...` 调用。
- 访问本机服务用 `curl --noproxy '*' http://127.0.0.1:<port>`。走 `localhost` 会被系统代理劫持。
- 这个 shell 没有 `timeout` 命令。zsh 下 `for f in $VAR` 不会按空格拆分。
- 时区：Mac 本地时钟是 UTC-5，管理页面显示本地时间，日志和 JSON 里是 UTC。用户在北京（UTC+8）。

常用命令（在项目根目录执行）：

```bash
N=/Users/jike/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node
$N node_modules/typescript/bin/tsc -p tsconfig.server.json --noEmit
$N node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
$N node_modules/typescript/bin/tsc -p tsconfig.tests.json --noEmit
$N node_modules/tsx/dist/cli.mjs --tsconfig tsconfig.server.json --test tests/r120-grow.test.ts
```

## 3. 改代码、上线的流程

因为 `tsx watch` 一保存就重启，所以：

1. **改动先在副本 `/Users/jike/grow-stage` 里做**。这个副本的 `node_modules` 也是软链接，可以直接跑上面的检查。现在它和线上完全一致。
2. 在副本里通过类型检查和测试。
3. **只在空闲时上线**：确认没有 `.data/grow/*/live-run.json`，并且没有 running 状态的轮动，然后执行 `zsh /Users/jike/grow-stage/apply.sh`。
4. `apply.sh` 只复制固定的文件列表：`server/grow/{page-api,engine,locale,runner,rotation,grow.service,grow.controller}.ts`、`tests/r120-grow.test.ts`、`web/main.tsx`。新增文件要先加进这个列表。
5. 上线后确认 `curl --noproxy '*' http://127.0.0.1:3100/api/health` 返回 200。

如果有任务在跑，必须得到用户明确同意才能中断它。改动可以先在副本里做好，等任务结束后再上线。`tests/`、`docs/` 不会被 API 引用，随时可以改。

## 4. 代码地图

| 文件 | 作用 |
|---|---|
| `server/grow/engine.ts` | 调本地引擎：窗口列表（不含任何代理信息）、开窗并拿 CDP 地址（`windowEndpoint`）、关窗。引擎代理检测失败时抛 `engine_proxy_down` |
| `server/grow/runner.ts` | 单个窗口的一次运行 `GrowRunner`：环境检查（出口国家）→ 养号（取关、关注、看视频、收藏）→ 采集（前台 trainerLoop 刷 Reels，后台 collectorLoop 用接口翻页，另有 prefetchLoop）。网络重试、无法播放、关注按钮缺失等容错都在这里 |
| `server/grow/page-api.ts` | 在已登录的 IG 页面里发只读请求：翻页、搜索、主页信息、出口 IP 国家（`ipCountry` / `egressCountry`） |
| `server/grow/locale.ts` | 10 个国家/地区的规则：文字判断、种子博主筛选、搜索词、CSV 格式 |
| `server/grow/dialogs.ts` | 弹窗处理（同意弹窗只勾必选项，永远不点「全部同意」） |
| `server/grow/rotation.ts` | 轮动调度 `Rotation`：排队、并发、每轮选项、结束条件、出错次数和排除、网络熔断（`pausedUntil`） |
| `server/grow/grow.service.ts` | Nest 服务：单窗口开始/停止、历史、导出、轮动开始/停止、定时启动（`scheduled.json`，每 15 秒检查一次） |
| `server/grow/grow.controller.ts` | 路由 `/api/admin/grow/*`，需要管理员会话 |
| `web/main.tsx` | 管理页面，「养号采集」菜单下有单窗口面板、`RotationStart` 表单（含 `WindowQueue` 拖动排序、定时）、`RotationPanel` |
| `tests/r120-grow.test.ts` | 纯逻辑测试，用假的 runner，不接触真实窗口或账号 |

## 5. 数据

都在 `.data/grow/` 下面：

- `<email>/`：`state.json`（`firstDone`、`seeds`、`fresh`、`watched`、`cursor` 等）、`collected.jsonl`、`authors.jsonl`、`runs.jsonl`、`run.log`（每个窗口的详细日志，排查问题先看这里）、`dialogs.log`；`live-run.json` 只在运行期间存在。
- `_rotations/<id>.json`：每次轮动一个文件，包含 `opts`、`turns`、`log`、`excluded`、`pausedUntil`。
- `_rotations/scheduled.json`：定时轮动。

当前参与轮动的窗口有 10 个：korea-2、japan-1、usa-1、uk-1、germany-1、france-1、brazil-1、singapore-1、indonesia-1、uae-1，`firstDone` 都是 true。korea-3 的 `firstDone` 是 false，用它跑 full 模式会执行完整的取关加关注流程。

## 6. 必须遵守的规则（用户定的）

- 对用户用**简体中文**回复。
- **不读、不打印任何凭据**：代理地址和账号密码、引擎令牌、`.env`、`accounts.txt`、管理员密码。不用管理员身份登录页面，开始和停止由用户自己点。`engine/data/profiles-meta.json` 里有代理凭据，2026-11-15 自动权限系统拦下过一个读取它的测试脚本，不要绕过。
- 结束进程只按 PID 来，**不用 `pkill -f` 之类按命令行匹配**，因为兄弟项目里有命令行相同的进程。
- 窗口保持最小化。不要在正在跑的窗口里做不必要的探测。不要点 challenge 或验证页面。
- 同一个窗口（账号）不能在两台 Mac 上同时运行。
- 运行几个小时的任务，数据放在 `/Users/jike/<job>/`，不要放 `/private/tmp`（重启后会被清空）。
- 下结论要区分三种情况：证据已确认的、只是推测的、还不知道的。不要把推测说成"很可能"。
- UI：**不要加灰色的解释性小字**（用户全局规范）。
- 用户给的操作截图、页面上显示的时间都是本地时间。

## 7. 最近一次事件：大量窗口失败（2026-11-15）

**已确认的事实（来自 Surge 日志 `~/Library/Logs/Surge/Surge-2026-11-11-212731.log`）**

- 06:28–08:09 UTC，Surge 节点 108.165.19.72 持续出现 `Connection timeout` 和"代理服务器在协议握手阶段关闭了连接"。出错的目标包括住宅代理网关 20.127.1.235:3333，也包括 api.anthropic.com、app.easykol.com、Apple 等其他站点。
- 结果是所有窗口一起出错：开窗时引擎代理检测失败（"代理不可用,已按设置阻止开号:读响应超时"）、翻页 `api_timeout` / `api_network_error`、页面 `ERR_TUNNEL_CONNECTION_FAILED`。
- 另一个 bug：ipinfo 超时后，代码改用 api.ip.sb，它的 `country` 字段是英文全名，于是出现"出口国家是 JAPAN"。

**已上线的修复**（细节见 [grow.md](grow.md) 的「2026-11-15」一节）

- 开窗被代理检测拦下：等 30 秒重试，再等 60 秒重试一次。
- 轮动中翻页遇到网络失败：依次等 20 秒、60 秒、120 秒再翻，第 4 次仍失败就结束本轮，`endReason:'network'`。
- 轮动网络熔断：10 分钟内有 2 个以上窗口因网络原因结束，就暂停开新窗口，暂停时长依次为 5、10、20、30 分钟。暂停期间的失败不计入窗口的出错次数。面板会显示暂停截止时间。
- `ipCountry` 只认两位国家代码。

**还没验证的**

- 翻页的网络重试和开窗重试没有在真实断网时跑过。熔断逻辑只有单测覆盖。
- 已建议用户把 Surge 换成稳定节点，或者改用能自动切换的策略组（url-test / fallback）。用户是否已经处理，不知道。

## 8. 待处理和待确认

1. **轮动养号一轮太长**（尤其是 uae，一批选 33–35 个种子博主，每轮要 5–6 小时）。已经给过用户几个缩短方案：每个博主少看几个视频、跳过推荐博主、第二轮起不新增关注、限制 uae 每批的人数。**用户还没选**，不要自行改。另外建议并发设为 3（这台 Mac 是 16 GB，每个窗口实际占 1.4–1.9 GB，10 个窗口同时开曾让机器崩溃）。
2. **视频"0 秒没播放"**：2026-11-13 21:27–23:04 UTC 多个窗口集中出现，原因不明。现在没播放的视频会刷新重试，不计为已看，连续 3 个会休息 2、5、10 分钟；第一次出现时会在 run.log 里记一条 `当时页面:...`（`pageSnap`）。下次出现时先看这条记录。
3. **关注按钮缺失**：连续 3 个账号没点到按钮时，先休息 5 分钟回首页，再次出现就以 `NeedsHuman` 停止。2026-11-13 indonesia-1 出现过一次，重试后成功。
4. [grow.md](grow.md)「Not yet verified on a real account」里列的项目仍未验证：de / fr / pt / es / ar / id 各语言的按钮文字、新加入国家的搜索词等。
5. **新 Mac**（MacBook Pro 18 GB）上有一份完整拷贝，但处于暂停状态（有 `~/Developer/.copy-on-hold` 标记）。启用步骤见 `ops/mac/操作指南.md`，必须先停掉旧 Mac 上的所有运行。

## 9. 其他

- `/Users/jike/ig-*` 下是更早的一次性采集脚本和结果（ig-collect-10k、ig-reels-10k、ig-jp 等），目前都没有在运行，和 grow 模块无关。需要时再看，不要删。
- `.local-review/` 是 Codex 之前评审用的目录，里面可能有凭据相关的内容，不要打印。
