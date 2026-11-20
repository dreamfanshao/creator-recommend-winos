#!/bin/bash
# 把「养号采集」从这台 Mac 搬到新 Mac。只在旧机器上执行一次。
# 用法: bash ops/mac/send-to-new-mac.sh <新机器IP>
#
# 会做的事: 关闭这台机器上的指纹窗口 → 停止浏览器引擎和它的管理窗口 → 把引擎(含登录态)、浏览器内核、
# 项目代码、采集进度、Node 拷到新机器。
# 不会动的事: 这台机器上的管理页服务(3100 / 5174)、数据库、accounts.txt。
set -euo pipefail

IP="${1:-}"
[ -n "$IP" ] || { echo "用法: bash ops/mac/send-to-new-mac.sh <新机器IP>"; exit 1; }
DEST="jike@$IP"

APP="$HOME/Developer/creator-recommend-winos"
OMG_PARENT="$HOME/Developer/omggrow"
OMG="$OMG_PARENT/omggrow-ai-browser-v1.0.13"
ENGINE="$OMG/engine"
KERNEL="$HOME/.cloakbrowser"
NODE_BIN="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"
MODULES="$HOME/Developer/creator-recommend-backend/node_modules"
ENGINE_URL="http://127.0.0.1:50327"
ENGINE_PORT=50327
MARK="Developer/.move-in-progress"
HOLD="Developer/.copy-on-hold"

RSH="ssh -o ControlMaster=auto -o ControlPath=$HOME/.ssh/move-%C -o ControlPersist=60m -o StrictHostKeyChecking=accept-new"
remote(){ $RSH "$DEST" "$@"; }
say(){ printf '\n== %s\n' "$*"; }
die(){ printf '\n停止: %s\n' "$*" >&2; exit 1; }

for p in "$APP/.env" "$APP/.data/grow" "$ENGINE/data/cloak-api-token" "$KERNEL" "$NODE_BIN" "$MODULES"; do
  [ -e "$p" ] || die "这台机器上找不到 $p"
done
mkdir -p "$HOME/.ssh"

say "1/5 连接新机器(第一次会问新机器的开机密码)"
remote true || die "连不上 $DEST。检查 IP、两台机器是否在同一个网络、新机器是否打开了「远程登录」"
[ "$(remote 'printf %s "$HOME"')" = "/Users/jike" ] || die "新机器的用户名必须是 jike(个人目录 /Users/jike)"
# 新机器上那份拷贝如果标了「暂停」(拷完后没启用过,旧机器又继续采集了),这次就把它刷新成旧机器现在的样子。
REFRESH=""
if remote "test -e Developer/omggrow || test -e Developer/creator-recommend-winos/.data"; then
  if remote "test -e $HOLD"; then
    remote "test ! -e Developer/creator-recommend-winos/.data/PG_VERSION" || die "新机器上的采集服务已经启动过,不能当作没用过的拷贝来刷新"
    REFRESH="--delete"
    echo "新机器上有一份暂停的旧拷贝,这次会用这台机器现在的数据刷新它。"
  else
    remote "test -e $MARK" || die "新机器上已经有采集环境了。为了不覆盖那边的新数据,这个脚本不再重复拷贝"
  fi
fi

say "2/5 关闭这台机器上的指纹窗口"
TOKEN="$(cat "$ENGINE/data/cloak-api-token")"
open_windows(){
  curl -s --noproxy '*' -m 20 -H "Authorization: Bearer $TOKEN" "$ENGINE_URL/v1/profiles" \
   | "$NODE_BIN" -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{for(const p of JSON.parse(d))if(p.isOpen&&p.email)console.log(p.email)}catch{process.exit(3)}})'
}
ENGINE_PID="$(lsof -nP -iTCP:$ENGINE_PORT -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
OPEN=""
if [ -n "$ENGINE_PID" ]; then OPEN="$(open_windows)" || die "读不到浏览器引擎的窗口列表"; fi
N=0; [ -n "$OPEN" ] && N="$(printf '%s\n' "$OPEN" | wc -l | tr -d ' ')"
echo "现在开着 $N 个窗口。"
echo "继续之前,请确认管理页里所有采集都已经点过「停止」。"
echo "接下来会关闭这 $N 个窗口,并停止这台机器上的浏览器引擎和它的管理窗口。"
printf '输入 yes 继续: '
read -r ANSWER
[ "$ANSWER" = "yes" ] || die "已取消,什么都没有改动"

if [ -n "$OPEN" ]; then
  printf '%s\n' "$OPEN" | while IFS= read -r email; do
    enc="$("$NODE_BIN" -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$email")"
    curl -s --noproxy '*' -m 60 -o /dev/null -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}' "$ENGINE_URL/v1/profiles/$enc/close" || true
  done
  for _ in $(seq 1 30); do [ -z "$(open_windows || true)" ] && break; sleep 2; done
  [ -z "$(open_windows || true)" ] || die "有窗口没能关闭,请在浏览器管理窗口里手动关掉后重新执行"
fi

say "3/5 停止浏览器引擎和管理窗口"
GUI_PIDS="$(pgrep -f "$OMG/node_modules/(\.bin/electron|electron/dist/Electron.app/Contents/MacOS/Electron)" || true)"
[ -n "$GUI_PIDS" ] && kill $GUI_PIDS 2>/dev/null || true
if [ -n "$ENGINE_PID" ]; then
  CWD="$(lsof -a -p "$ENGINE_PID" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
  [ "$CWD" = "$ENGINE" ] || die "50327 端口上的进程不是这份浏览器引擎($CWD),没有停止它"
  kill "$ENGINE_PID"
  for _ in $(seq 1 30); do lsof -nP -iTCP:$ENGINE_PORT -sTCP:LISTEN -t >/dev/null 2>&1 || break; sleep 1; done
  lsof -nP -iTCP:$ENGINE_PORT -sTCP:LISTEN -t >/dev/null 2>&1 && die "浏览器引擎没有退出"
fi
for _ in $(seq 1 20); do pgrep -f "$KERNEL/chromium" >/dev/null || break; sleep 1; done
pgrep -f "$KERNEL/chromium" >/dev/null && die "还有指纹窗口在运行,请手动关掉后重新执行"

say "4/5 拷贝到新机器(约 3 GB,局域网几分钟到十几分钟,请不要关闭这个窗口)"
remote "mkdir -p Developer/omggrow Developer/creator-recommend-winos/.data/grow Developer/node/bin .cloakbrowser && touch $MARK"
echo "· 浏览器引擎和 10 个窗口的登录态"
rsync -a $REFRESH -e "$RSH" "$OMG_PARENT/" "$DEST:Developer/omggrow/"
echo "· 浏览器内核"
rsync -a -e "$RSH" "$KERNEL/" "$DEST:.cloakbrowser/"
echo "· 项目代码和配置"
rsync -a -e "$RSH" --exclude '/node_modules' --exclude '/.git' --exclude '/dist' --exclude '/.data' \
  --exclude '/.data-test-review*' --exclude '/.local-review' --exclude '/.pnpm-store' --exclude '/accounts.txt' \
  --exclude '*.creator-db.lock' "$APP/" "$DEST:Developer/creator-recommend-winos/"
echo "· 各窗口的采集进度"
rsync -a $REFRESH -e "$RSH" "$APP/.data/grow/" "$DEST:Developer/creator-recommend-winos/.data/grow/"
echo "· 依赖包"
rsync -a -e "$RSH" "$MODULES/" "$DEST:Developer/creator-recommend-winos/node_modules/"
echo "· Node"
rsync -a -e "$RSH" "$NODE_BIN" "$DEST:Developer/node/bin/node"

say "5/5 检查新机器"
remote 'Developer/node/bin/node -v >/dev/null && test -s Developer/omggrow/omggrow-ai-browser-v1.0.13/engine/data/cloak-api-token && test -f Developer/creator-recommend-winos/.env && test -f Developer/creator-recommend-winos/node_modules/tsx/dist/cli.mjs' \
  || die "新机器上的文件不完整,请重新执行这个脚本"
echo "新机器上的采集进度: $(remote 'ls Developer/creator-recommend-winos/.data/grow | wc -l' | tr -d ' ') 个窗口"
remote "rm -f $MARK $HOLD"

cat <<EOF

完成。
下一步: 到新机器上打开「终端」,执行
  bash ~/Developer/creator-recommend-winos/ops/mac/start.sh

注意: 这台机器上不要再打开浏览器引擎和那 10 个窗口,同一个账号不能在两台机器上同时在线。
EOF
