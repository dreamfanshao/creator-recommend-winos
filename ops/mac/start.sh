#!/bin/bash
# 在新 Mac 上启动「养号采集」。每次开机后,在新机器自己的「终端」里执行一次:
#   bash ~/Developer/creator-recommend-winos/ops/mac/start.sh
# 已经在运行的部分不会重复启动。Surge 在另一台机器上时,第一次执行要带上那台机器的 IP(见下面)。
set -u

APP="$HOME/Developer/creator-recommend-winos"
OMG="$HOME/Developer/omggrow/omggrow-ai-browser-v1.0.13"
LOGS="$HOME/collect-logs"
export PATH="$HOME/Developer/node/bin:$PATH"
mkdir -p "$LOGS"

API_PORT="${PORT:-3100}"
listening(){ lsof -nP -iTCP:"$1" -sTCP:LISTEN -t >/dev/null 2>&1; }
# 等端口起来;第三个参数是进程号,进程已经退出就不再等。
wait_port(){ for _ in $(seq 1 "$2"); do listening "$1" && return 0; [ -n "${3:-}" ] && ! kill -0 "$3" 2>/dev/null && return 1; sleep 1; done; return 1; }
die(){ printf '\n停止: %s\n' "$*" >&2; exit 1; }

# 拷贝之后旧机器又继续用这些窗口时,这里的登录态就过期了,而且同一个账号不能两边同时在线。
[ -e "$HOME/Developer/.copy-on-hold" ] && die "这份拷贝处于暂停状态:旧机器还在用这些窗口。要启用新机器,先在旧机器上停掉采集,重新执行一次搬迁脚本(send-to-new-mac.sh),再来执行这个脚本"

command -v node >/dev/null || die "找不到 Node($HOME/Developer/node/bin/node),请先在旧机器上执行搬迁脚本"
[ -f "$APP/.env" ] || die "找不到项目($APP),请先在旧机器上执行搬迁脚本"

# 指纹窗口要先经 Surge 出墙,再接各自的住宅代理(引擎的「代理链」)。Surge 可以在本机,也可以在另一台机器上:
#   bash start.sh               用上次记住的地址;没记过就用本机的 Surge
#   bash start.sh 10.0.9.164    用这台机器上的 Surge,并记住这个地址
#   bash start.sh 127.0.0.1     改回用本机的 Surge
SURGE_FILE="$HOME/Developer/.surge-host"
if [ "${1:-}" != "--no-surge" ]; then
  if [ -n "${1:-}" ]; then
    printf '%s' "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' || die "参数要写成 IP 地址,例如 bash start.sh 10.0.9.164"
    printf '%s\n' "$1" > "$SURGE_FILE"
  fi
  SURGE_HOST="$(cat "$SURGE_FILE" 2>/dev/null || true)"; SURGE_HOST="${SURGE_HOST:-127.0.0.1}"
  nc -z -G 5 "$SURGE_HOST" 8888 >/dev/null 2>&1 || die "连不上 Surge($SURGE_HOST:8888)。确认那台机器开着、没睡眠、Surge 在运行并允许局域网访问;如果它的 IP 变了,用新 IP 再执行: bash start.sh <新IP>"
  export HTTP_PROXY="http://$SURGE_HOST:8888" HTTPS_PROXY="http://$SURGE_HOST:8888" ALL_PROXY="socks5h://$SURGE_HOST:6152" NO_PROXY="127.0.0.1,localhost"

  # 引擎从 settings.json 读「系统代理」,只在启动时读一次,所以要在引擎启动前写好。
  SETTINGS="$OMG/engine/data/settings.json"
  WANT="$SURGE_HOST:8888"
  HAVE="$(node -e 'try{process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).systemProxyOverride||""))}catch{}' "$SETTINGS")"
  if [ "$HAVE" != "$WANT" ]; then
    listening 50327 && die "浏览器引擎已经在运行,现在改不了它的代理地址($HAVE → $WANT)。重启这台机器后再执行: bash start.sh $SURGE_HOST"
    node -e 'const fs=require("fs"),f=process.argv[1];let s={};try{s=JSON.parse(fs.readFileSync(f,"utf8"))}catch{};s.chainEnabled=true;s.systemProxyOverride=process.argv[2];fs.writeFileSync(f,JSON.stringify(s,null,2))' "$SETTINGS" "$WANT" || die "写不了 $SETTINGS"
    echo "Surge 地址已设为 $WANT"
  fi
fi

echo "1/4 浏览器引擎"
if ! listening 50327; then
  (cd "$OMG/engine" && nohup bash start-engine.sh >>"$LOGS/engine.log" 2>&1 &)
  wait_port 50327 60 || die "浏览器引擎没有起来,看 $LOGS/engine.log"
fi

echo "2/4 采集服务"
if ! listening "$API_PORT"; then
  LOCK="$APP/.data.creator-db.lock"
  if [ -f "$LOCK" ]; then
    LOCK_PID="$(sed -E 's/.*"pid":([0-9]+).*/\1/' "$LOCK")"
    if ps -p "$LOCK_PID" -o command= 2>/dev/null | grep -q "server/main.ts"; then die "采集服务进程 $LOCK_PID 还在但没有响应,重启这台机器后再执行"; fi
    rm -f "$LOCK"
  fi
  # 第一次启动:数据库只能建在空目录里,先把采集进度挪开,建好再放回去。
  if [ ! -f "$APP/.data/PG_VERSION" ] && [ -d "$APP/.data/grow" ]; then
    rm -f "$APP/.data/.DS_Store"
    mv "$APP/.data/grow" "$APP/.grow-parked" && rmdir "$APP/.data" || die "$APP/.data 里有别的文件,数据库建不了"
  fi
  cd "$APP" || die "进不去 $APP"
  SCHEDULER_ENABLED=false nohup node node_modules/tsx/dist/cli.mjs --tsconfig tsconfig.server.json server/main.ts >>"$LOGS/server.log" 2>&1 &
  wait_port "$API_PORT" 120 $!; UP=$?
  if [ -d "$APP/.grow-parked" ] && [ -f "$APP/.data/PG_VERSION" ] && [ ! -e "$APP/.data/grow" ]; then mv "$APP/.grow-parked" "$APP/.data/grow"; fi
  [ "$UP" = 0 ] || die "采集服务没有起来,看 $LOGS/server.log"
fi
[ -d "$APP/.grow-parked" ] && die "采集进度还停在 $APP/.grow-parked,没有放回去,先不要开始采集"

echo "3/4 管理页"
if ! listening 5174; then
  (cd "$APP" && nohup node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5174 --strictPort >>"$LOGS/web.log" 2>&1 &)
  wait_port 5174 60 || die "管理页没有起来,看 $LOGS/web.log"
fi

echo "4/4 浏览器管理窗口和防睡眠"
if ! pgrep -f "$OMG/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" >/dev/null; then
  (cd "$OMG/desktop" && CLOAK_API_TOKEN_FILE="$OMG/engine/data/cloak-api-token" nohup node "$OMG/node_modules/.bin/electron" . >>"$LOGS/desktop.log" 2>&1 &)
fi
pgrep -x caffeinate >/dev/null || (nohup caffeinate -ims >/dev/null 2>&1 &)

IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo '<这台机器的IP>')"
cat <<EOF

已启动。
在这台机器上看管理页:  http://127.0.0.1:5174
在旧机器上看管理页:    先执行  ssh -N -L 15174:127.0.0.1:5174 jike@$IP
                       再打开  http://127.0.0.1:15174
EOF
