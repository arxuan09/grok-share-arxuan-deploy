#!/usr/bin/env bash
# grok-share-arxuan 一键部署（在部署目录内运行）：
#   1. 检查 Docker / Docker Compose
#   2. 没有 .env 时生成一份并引导填写
#   3. 准备数据目录、拉取镜像、启动
#   4. 等网关健康检查和授权校验通过，打印访问地址
#
# 也可以免交互：LICENSE_KEY=xxx ADMIN_PASSWORD=xxx GATEWAY_PORT=18081 ./install.sh
# 重复运行是安全的：已有 .env 不会被覆盖，数据不会丢；改完 .env 再跑一次就按新配置重启。
# 审计接口（用户中心）不在这里配置，部署后到管理台「设置 → 审计接口」填写。
set -euo pipefail

cd "$(dirname "$0")"

info() { printf '\033[32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[提示]\033[0m %s\n' "$*"; }
die()  { printf '\033[31m[错误]\033[0m %s\n' "$*" >&2; exit 1; }

SERVICE="grok-share-arxuan"

# ---------- 1. 环境检查 ----------
command -v docker >/dev/null 2>&1 \
  || die "没有安装 Docker。可以用官方脚本安装：curl -fsSL https://get.docker.com | sh"
docker info >/dev/null 2>&1 \
  || die "无法连接 Docker（没启动，或当前用户没有权限）。请用 root 运行，或先 systemctl start docker"
docker compose version >/dev/null 2>&1 \
  || die "需要 Docker Compose v2（docker compose 命令）。请升级 Docker，或安装 docker-compose-plugin"
command -v curl >/dev/null 2>&1 || die "需要 curl"
[ -f docker-compose.yml ] && [ -f .env.example ] \
  || die "请在部署目录内运行（找不到 docker-compose.yml / .env.example）"

# ---------- 2. 配置文件 .env ----------

# env_get KEY：读 .env 里 KEY 的值（去掉首尾引号）。
env_get() {
  [ -f .env ] || return 0
  sed -n "s/^$1=//p" .env | tail -n 1 | sed -e "s/^['\"]//" -e "s/['\"]$//"
}

# env_set KEY VALUE：写入 / 替换 .env 里的 KEY。值原样写入，不经过 sed 转义。
env_set() {
  local key=$1 value=$2 tmp
  tmp=$(mktemp)
  KEY="$key" VALUE="$value" awk '
    BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VALUE"]; done = 0 }
    index($0, k "=") == 1 { if (!done) { print k "=" v; done = 1 } ; next }
    { print }
    END { if (!done) print k "=" v }
  ' .env >"$tmp"
  cat "$tmp" >.env
  rm -f "$tmp"
}

is_tty() { [ -t 0 ] && [ -t 1 ]; }

# ask_secret KEY 提示语：不回显的输入（密码），回车保留当前值。
ask_secret() {
  local key=$1 prompt=$2 input
  read -r -s -p "$prompt: " input || true
  echo
  if [ -n "$input" ]; then env_set "$key" "$input"; fi
}

# ask KEY 提示语：交互式询问，回车保留当前值。
ask() {
  local key=$1 prompt=$2 cur input
  cur=$(env_get "$key")
  if [ -n "$cur" ]; then
    read -r -p "$prompt [当前：$cur，回车保留]: " input || true
  else
    read -r -p "$prompt: " input || true
  fi
  if [ -n "$input" ]; then env_set "$key" "$input"; fi
}

if [ -f .env ]; then
  info "使用已有的 .env（不会覆盖）"
else
  cp .env.example .env
  chmod 600 .env
  info "已生成 .env"

  # 命令行传入的环境变量优先（免交互部署）
  for key in LICENSE_KEY ADMIN_PASSWORD GATEWAY_PORT; do
    if [ -n "${!key:-}" ]; then env_set "$key" "${!key}"; fi
  done

  if is_tty && [ -z "${LICENSE_KEY:-}" ]; then
    echo
    echo "请填写配置（直接回车保留默认值，之后也可以编辑 .env 再重新运行本脚本）："
    ask LICENSE_KEY "授权码 LICENSE_KEY（必填，和 gemini-share-arxuan 的不通用）"
    ask_secret ADMIN_PASSWORD "后台密码（可选，回车跳过 = 用授权码登录后台）"
    ask GATEWAY_PORT "对外端口"
  fi
fi

# 校验
[ -n "$(env_get LICENSE_KEY)" ] || die "LICENSE_KEY 还没填。请编辑 .env 填写后重新运行 ./install.sh"
for key in MYSQL_PORT REDIS_PORT REDIS_DB; do
  val=$(env_get "$key")
  case "$val" in *[!0-9]*) die "$key 必须是数字：$val" ;; esac
done
port=$(env_get GATEWAY_PORT); port=${port:-18081}
case "$port" in ''|*[!0-9]*) die "GATEWAY_PORT 必须是数字：$port" ;; esac
[ -f groklist.js ] || die "找不到 groklist.js（快捷菜单脚本），请从部署仓库重新拉取"

# ---------- 3. 启动 ----------
mkdir -p data/mysql data/redis

info "拉取镜像"
if ! docker compose pull; then
  image=$(docker compose config --images 2>/dev/null | grep -i "$SERVICE" | head -n 1 || true)
  if [ -n "$image" ] && docker image inspect "$image" >/dev/null 2>&1; then
    warn "拉取失败，使用本地已有的镜像 $image"
  else
    die "拉取镜像失败，请检查网络（服务器要能访问 Docker Hub）"
  fi
fi
info "启动服务"
docker compose up -d

# ---------- 4. 等待就绪 ----------
info "等待网关就绪（最多 3 分钟，首次启动要初始化数据库）"
ok=0
for _ in $(seq 1 90); do
  if curl -fsS -m 3 "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
docker compose ps
if [ "$ok" != 1 ]; then
  die "网关 3 分钟内没有就绪。查看日志：docker compose logs --tail 100 $SERVICE"
fi

# 授权校验在启动后异步进行（几秒到几十秒）。没通过时除 /health 和管理台外所有页面都返回 503。
info "等待授权校验"
licensed=0
for _ in $(seq 1 45); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 5 "http://127.0.0.1:${port}/__grok/login" || true)
  if [ "$code" != "503" ] && [ "$code" != "000" ]; then licensed=1; break; fi
  sleep 2
done
if [ "$licensed" != 1 ]; then
  warn "授权校验还没通过（页面会返回 503）。请确认 .env 里的 LICENSE_KEY 正确、这台服务器的公网 IP 已授权，"
  warn "原因可以在管理台「授权」页看，或查看日志：docker compose logs --tail 50 $SERVICE | grep -i license"
  warn "改好 .env 后重新运行 ./install.sh 即可"
fi

ip=$(hostname -I 2>/dev/null | awk '{print $1}')
echo
info "部署完成"
if [ -n "$(env_get ADMIN_PASSWORD)" ]; then
  echo "    管理台：http://${ip:-服务器IP}:${port}/admin/   （用 .env 里的 ADMIN_PASSWORD 登录）"
else
  echo "    管理台：http://${ip:-服务器IP}:${port}/admin/   （用授权码 LICENSE_KEY 登录）"
fi
echo "    用户入口：http://${ip:-服务器IP}:${port}/"
echo "    下一步：1) 管理台「设置 → 审计接口」填写你的用户中心接口（不填 = 本地测试模式，仅供测试）"
echo "            2) 管理台「账号池」添加 Grok 账号（号池默认是空的）"
echo "            3) 正式使用请配域名 + HTTPS 反向代理，务必开启 WebSocket，见 README"
