# Creator Recommend WinOS

Instagram 博主推荐的云服务器版。不用云手机，所有自动化都跑在香港 Windows 云服务器（当前为腾讯云 Lighthouse）的比特浏览器里。每个环境绑定一条目标国家的静态住宅代理，账号身份由代理决定；香港机房 IP 永远不用来登录 Instagram。

```
NestJS 控制面 ──SSH 隧道──▶ Windows 宿主 · 比特浏览器(127.0.0.1:54345)
                                 ├─ 环境 A ─SOCKS5─▶ 美国住宅 IP ─▶ 账号 A
                                 └─ 环境 B ─SOCKS5─▶ 美国住宅 IP ─▶ 账号 B
```

全流程：缺号自动买号 → 建环境 → 密码 + 2FA 首登 → 7 天分阶段养号 → 首页/Explore/Reels/推荐账号采集 → 规则、图文 AI、主页核验三层过滤 → 交付结果。

两个入口：管理台「一键开启全流程」，以及外部接口 `POST /api/v1/runs`。

## 文档

- [开发文档（设计与实现依据）](docs/development-plan.md)
- [Windows 宿主搭建](docs/windows-host-setup.md)
- [外部接口](docs/api.md)
- [养号/采集限制与实测记录](docs/limits.md)

## 本地运行

需要 Node 22.12–24 和 pnpm。

```bash
pnpm install
pnpm setup            # 生成私有 .env（随机密钥与管理员密码）
pnpm dev              # API :3100，管理台 http://127.0.0.1:5173
```

首次使用顺序：

1. 在「AI 与接口」配置 Qwen Key。
2. 在「宿主」添加 Windows 服务器，点「连通性测试」。
3. 在「代理」添加住宅代理。
4. 在「采购」配置账号鸭；也可以在「账号」手动导入 `用户名:密码:2FA`。
5. 回到「全流程」创建任务。

## 检查

```bash
# 标准方式（全新 pnpm install --frozen-lockfile 之后）
pnpm check
# 本机开发方式：不依赖 pnpm，也不需要 node 在 PATH 上（会自动找 Node 22–24）
scripts/node.sh scripts/check.mjs            # 三份类型检查 + 测试 + 构建
scripts/node.sh scripts/check.mjs --no-build
pnpm eval --dry       # 校验评测集；配置 QWEN_API_KEY 后去掉 --dry 跑真实评测
```

开发机上的 `node_modules` 可能是指向 sibling 项目的软链接，此时 pnpm 会报 `ERR_PNPM_UNSAFE_MODULES_DIR`，请改用 `scripts/check.mjs`。部署时删除软链接，执行 `pnpm install --frozen-lockfile`（`pnpm-lock.yaml` 与 package.json 的固定版本一致）。

账号鸭只读诊断（不会下单，只输出布尔值、计数和失败标签）：管理台接口 `POST /api/admin/procurement/diagnose`，或对**数据库副本**执行 `DATA_DIR=<副本目录> scripts/node.sh node_modules/tsx/dist/cli.mjs --tsconfig tsconfig.server.json scripts/duck-diagnose.ts`。

## 默认安全开关

- 真实购买关闭（`ACCOUNT_DUCK_ALLOW_PURCHASE=false`）。开启后仍需在任务里确认，或同时开启 `AUTO_PURCHASE`。
- 每次会话开头核验出口 IP、国家、时区和语言，任一不符就终止。
- 遇到 429 立即停止本次会话并暂停账号；不再强制锁到次日，管理员明确解除后可复测，调度不会自行重试。Please wait、challenge 等其他限制仍按原规则处理。
- 凭据、Cookie、截图和无障碍树不落盘、不进日志。
- 不接受 sessionid / Cookie 导入。
