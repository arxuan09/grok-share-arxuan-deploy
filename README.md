# grok-share-arxuan 部署文档

Grok 号池共享网关。部署后用户通过你的业务系统登录、选车，直接使用 grok.com 网页版；你只需要准备授权码、Grok 账号，以及（正式运营时）审计接口。

- [部署](#部署)：一键脚本 / Docker Compose 两种方式
  - [用域名 + HTTPS 访问（反向代理配置）](#用域名--https-访问反向代理配置)：**一直转圈、提示连接丢失的看这里**
- [配置说明（.env）](#配置说明env)
- [使用外部 MySQL / Redis](#使用外部-mysql--redis不启动自带实例)
- [多实例部署](#多实例部署)
- [更新](#更新)
- [添加 Grok 账号](#添加-grok-账号)
- [用户怎么用：选车、换车、对话跟着人走](#用户怎么用选车换车对话跟着人走)
- [对接你的用户中心（审计接口）](#对接你的用户中心审计接口)
- [业务系统对接](#业务系统对接)
- [自定义快捷菜单（groklist.js）](#自定义快捷菜单groklistjs)
- [管理接口（可选）](#管理接口可选)
- [常见问题](#常见问题)

**部署要求**：Linux 服务器、Docker 20.10+、Docker Compose v2（`docker compose` 命令）、能访问 grok.com（服务器在国内的话，在管理台「代理池」给账号配代理）。

**授权**：授权码是 grok-share-arxuan 专用的，和 gemini-share-arxuan 的**不通用**。同一台服务器上两个都部署时，各填各的 `LICENSE_KEY`。

---

## 部署

两种方式效果一样，选一种即可。所有配置都在 `.env` 文件里，**`docker-compose.yml` 不需要修改**。

### 方式一：一键部署脚本（推荐）

```bash
git clone https://github.com/arxuan09/grok-share-arxuan-deploy.git
cd grok-share-arxuan-deploy
./install.sh
```

脚本会：

1. 检查 Docker / Docker Compose；
2. 生成 `.env`，引导你填写授权码、后台密码（可选）和端口；
3. 准备数据目录、拉取镜像、启动；
4. 等网关和授权校验就绪后，打印管理台地址。

也可以免交互部署，把配置写在命令前面：

```bash
LICENSE_KEY=你的授权码 ADMIN_PASSWORD=后台密码 GATEWAY_PORT=18081 ./install.sh
```

`install.sh` 可以重复运行：已有的 `.env` 不会被覆盖，数据不会丢。改完 `.env` 后再跑一次就会按新配置重启。

### 方式二：Docker Compose

```bash
git clone https://github.com/arxuan09/grok-share-arxuan-deploy.git
cd grok-share-arxuan-deploy
cp .env.example .env
vim .env                 # 填 LICENSE_KEY；可选：后台密码、端口
docker compose up -d
```

启动后检查：

```bash
docker compose ps                                # 三个容器都应是 healthy
docker compose logs -f grok-share-arxuan         # 看日志，出现 license check: ok 即授权通过
```

### 部署完成后

1. 浏览器打开 `http://服务器IP:18081/admin/`，用后台密码登录管理台（没设置 `ADMIN_PASSWORD` 时就是授权码）；
2. 「设置 → 审计接口」填写你的用户中心接口（见[对接你的用户中心](#对接你的用户中心审计接口)），保存立即生效；
3. 「账号池」添加 Grok 账号（**号池默认是空的**，见[添加 Grok 账号](#添加-grok-账号)）；
4. 服务器在国内或者想让每个号走不同出口的，在「代理池」添加代理，再分配给账号。

### 用域名 + HTTPS 访问（反向代理配置）

正式使用时，在网关前面加一层反向代理（nginx、宝塔、Nginx Proxy Manager、Caddy 等），把你的域名转发到 `127.0.0.1:端口`，HTTPS 证书配在反向代理上。

**grok 网页版聊天走 WebSocket，反向代理必须支持 WebSocket**，否则进得去页面、发消息却一直转圈，或者提示「连接丢失」。另外：

- **关闭缓冲**：回复是一边生成一边传回来的，反代缓冲会让回复卡住、最后才整段出来；
- **加长超时**：WebSocket 连接会一直保持，长回复、生图也要较久；
- **传 `X-Forwarded-Proto`**：网关据此给登录 cookie 加 `Secure`；
- **调大缓冲区**：grok 页面的响应头较大，nginx 默认 4K–8K 可能放不下而返回 502。

**nginx / 宝塔**：宝塔在「网站 → 设置 → 反向代理 → 配置文件」里改。

先在 `http { }` 段（宝塔：「软件商店 → nginx → 设置 → 配置修改」）加一次：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
```

站点里：

```nginx
location / {
    proxy_pass http://127.0.0.1:18081;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;

    proxy_set_header Upgrade $http_upgrade;          # 必须：WebSocket
    proxy_set_header Connection $connection_upgrade;

    proxy_buffer_size 64k;                           # 防止进入 grok 页面 502
    proxy_buffers 8 64k;
    proxy_busy_buffers_size 128k;

    proxy_buffering off;                             # 回复流式输出
    proxy_request_buffering off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    client_max_body_size 50m;                        # 上传图片 / 文件
}
```

**Nginx Proxy Manager**：Proxy Host → Details 里打开 **Websockets Support**；再到 **Advanced** 选项卡，把下面几行填进 Custom Nginx Configuration：

```nginx
proxy_buffer_size 64k;
proxy_buffers 8 64k;
proxy_busy_buffers_size 128k;
proxy_buffering off;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
client_max_body_size 50m;
```

**套了好几层反代的**（比如 Nginx Proxy Manager → 宝塔 nginx → 网关）：**每一层都要配 WebSocket 和上面这些项**。

**Caddy** 自动支持 WebSocket，只需要关闭缓冲：

```
你的域名 {
    reverse_proxy 127.0.0.1:18081 {
        flush_interval -1
    }
}
```

正式运营一定要用 HTTPS：用户靠 cookie 保持登录，HTTP 下 cookie 可能被截获。

---

## 配置说明（.env）

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `LICENSE_KEY` | 是 | 授权码（grok-share-arxuan 专用，和 gemini-share-arxuan 的不通用） |
| `ADMIN_PASSWORD` | 否 | 管理台 `/admin/` 的登录密码。不填就用授权码；填了就只能用它登录，授权码不再能进后台 |
| `GATEWAY_PORT` | 否 | 对外端口，默认 `18081` |

数据库（默认用部署自带的 MySQL / Redis 容器，一般不用改）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MYSQL_HOST` | `mysql` | MySQL 地址。`mysql` 即自带容器；用外部 MySQL 时填它的地址 |
| `MYSQL_PORT` | `3306` | |
| `MYSQL_USER` | `root` | 自带 MySQL 只支持 `root` |
| `MYSQL_PASSWORD` | `grok123` | 用自带 MySQL 时，只在第一次初始化（`data/mysql` 为空）时生效，之后**不要再改** |
| `MYSQL_DATABASE` | `grok` | 库名。用外部 MySQL 时需要提前建好 |
| `REDIS_HOST` | `redis` | Redis 地址。`redis` 即自带容器 |
| `REDIS_PORT` | `6379` | |
| `REDIS_PASSWORD` | 空 | Redis 密码。用自带 Redis 时，填了会自动开启密码认证 |
| `REDIS_DB` | `0` | Redis 库编号（0–15）。同一个 Redis 上还放着别的网关（比如 gemini-share-arxuan）时用不同编号隔开 |

数据库密码不要包含 `@`、`/`、`:` 这类特殊字符。

修改后执行 `docker compose up -d`（或再跑一次 `./install.sh`）生效。

**审计接口、健康检查间隔、测活并发数、新号初始化年龄、对话记录保留天数、虚拟车、TLS 指纹等都不在 `.env` 里**，在管理台「设置」里改，保存立即生效、无需重启：

- 审计接口 `OAuth` 和 `Limit` 必须**同时填写**（正式运营）或**同时留空**（本地测试模式），`Notify` 可选；
- 还没填的时候是**本地测试模式**：不对接外部用户中心，改用管理台「测试用户」页建号登录，按模型限制每日次数。只用于联调测试，不要用于正式运营。

### 使用外部 MySQL / Redis（不启动自带实例）

默认会启动自带的 MySQL 和 Redis 容器。已经有自己的 MySQL / Redis 时，可以改成连外部的，并且不再启动自带的实例（可以只换其中一个）。

**1. 准备外部服务**

- MySQL 8：提前建好库，账号要有这个库的全部权限（网关启动时会自动建表）：

  ```sql
  CREATE DATABASE grok CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
  ```

- Redis 6 及以上：确定要用的库编号（`REDIS_DB`，0–15），别和同一个 Redis 上的其他网关重复。

**2. 改 `.env`**

填 `MYSQL_HOST` / `MYSQL_PORT` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_DATABASE`，以及 `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` / `REDIS_DB`。

网关跑在容器里：外部服务在同一台服务器上时，`HOST` 要填服务器的内网 IP，**不能填 `127.0.0.1` / `localhost`**；对应的 MySQL / Redis 也要监听这个 IP，并允许 Docker 网段（通常是 `172.16.0.0/12`）连接。

**3. 改 `docker-compose.yml`，去掉不用的自带服务**

- 用外部 MySQL：删掉整段 `mysql:` 服务，以及 `grok-share-arxuan` 下 `depends_on` 里的 `mysql` 那一项；
- 用外部 Redis：删掉整段 `redis:` 服务，以及 `depends_on` 里的 `redis` 那一项；
- 两个都用外部：两段服务都删掉，`depends_on` 整个删掉。

**4. 启动**

```bash
docker compose up -d --remove-orphans     # --remove-orphans 会停掉并删除之前启动过的自带容器
docker compose logs --tail 50 grok-share-arxuan    # 没有 database / redis 报错即连接成功
```

**之前用自带数据库跑过、要把数据搬过去**

- MySQL（账号、对话记录、设置都在这里）：先导出再导入外部库：

  ```bash
  docker exec grok-share-arxuan-mysql mysqldump -uroot -p<原 MYSQL_PASSWORD> --single-transaction grok > grok.sql
  mysql -h <外部地址> -u <用户> -p <库名> < grok.sql
  ```

- Redis 可以不迁移：里面只有登录会话和临时状态，用户重新登录一次即可。

**以后更新**

因为本地改过 `docker-compose.yml`，`git pull` 前先暂存本地修改：

```bash
git stash && git pull && git stash pop && ./update.sh
```

---

## 多实例部署

一台服务器不够用时，可以在几台服务器上各部署一个网关，连**同一套** MySQL 和 Redis，前面用负载均衡分流。

**不用指定主从**：每台照常部署，`.env` 里填同一套 MySQL / Redis（做法见[使用外部 MySQL / Redis](#使用外部-mysql--redis不启动自带实例)）。它们会自动选出一台主实例，负责定时测活、代理测活和清理过期对话；主实例停掉后，别的实例 20 秒内自动接手。每台都能服务用户，管理台打开哪台都一样。

要注意的：

- **每台服务器的出口 IP 都要授权**，没授权的那台会全部返回 503。管理台「授权」页的「运行中的实例」能看到每台的 IP 和授权状态；
- 每台的 `LICENSE_KEY`、`ADMIN_PASSWORD`、`MYSQL_*`、`REDIS_*`（包括 `REDIS_DB`）要一致，改过 `groklist.js` 的也要同步到每台；服务器时间要准；
- **账号都绑上代理**，否则同一个号会从几台服务器的 IP 访问 grok，容易被风控；
- 代理设了 IP 白名单的，把每台服务器的 IP 都加进去。代理测活只在主实例上做，别的实例连不上时管理台看不出来；
- 负载均衡最好让同一个用户固定到同一台，并且要支持 WebSocket（见[反向代理配置](#用域名--https-访问反向代理配置)）；
- 「测活并发数」是所有实例加起来的总数，不用按台数去除。从 1.2.2 或更早版本升级、之前特意调小过的，可以调回来；
- 每个实例最多用 25 个数据库连接，超过 5 个实例时，调大 MySQL 的 `max_connections`（默认 151）。

更新时每台都执行一次 `git pull && ./update.sh`，顺序不限。新旧版本混着跑的时候，旧版本那台仍会自己测活，全部更新完就好了。

---

## 更新

```bash
cd 部署目录
git pull
./update.sh
```

`update.sh` 只拉取并重建网关容器，不动 MySQL / Redis；新容器起来后自动删除本产品的旧镜像，不碰这台机器上的其它镜像。新版本启动失败时旧镜像还在，可以回滚。数据都在 `data/` 目录里，更新不会丢。

改过 `groklist.js` 的，`git pull` 冲突时先 `git stash`，拉完再 `git stash pop` 合并自己的改动。

---

## 添加 Grok 账号

推荐在管理台「账号池」里操作。

### Cookie 怎么取

在浏览器里登录 grok.com，用开发者工具或 Cookie 导出插件，复制 **grok.com 页面的完整 Cookie**（`名字=值; 名字=值; …` 这种整串）直接粘进去即可。

- 网关只保留其中的 `sso`、`sso-rw`、`x-userid`，设备 ID、统计类 cookie 会自动丢掉，不用手动挑；
- 只粘 `sso` 的值也可以，但带上 `x-userid` 能更准确地识别是不是同一个号。

### 添加 / 批量导入

- 「添加账号」：粘一个号的 Cookie 就行，账号类型会自动识别；
- 「批量导入」：**一行一个号**，可以统一指定代理，一次导入几千个也可以；
- **测完才上架**：新加的号会马上在后台测活、识别类型、完成初始化，都好了才出现在用户的选车页，之前显示「待测活」。一直是「待测活」多半是代理不通，换好代理后点「测活」；可以用状态筛选「仅待测活」把它们找出来；
- **自动去重**：已经在号池里的号（按 `x-userid` / sso 识别）只更新 Cookie 并重新启用，不会重复添加。号掉线了，重新导出 Cookie 再导入一次即可。

### 测活和额度

网关定时检查每个号（间隔在「设置」里改，也可以在列表里手动「测活」），失效的号自动停用，并记录额度：

- 免费号按次数：Auto / Fast / Expert 各自的剩余次数；
- SuperGrok / Heavy 是每周总额度池，显示「周额度 剩余 xx%」，鼠标悬停可以看重置时间。

用户的选车页按剩余额度显示每辆车的余量百分比。

**测活并发数**：「设置 → 测活并发数」，同时测几个号，默认 5，可填 1–50，保存立即生效。每个号大约要 3 秒，设置页会按你的账号数估算一轮要多久：

| 账号数 | 并发 5 | 并发 20 | 并发 50 |
| --- | --- | --- | --- |
| 100 | 约 1 分钟 | 约 15 秒 | 约 6 秒 |
| 1000 | 约 10 分钟 | 约 2.5 分钟 | 约 1 分钟 |
| 5000 | 约 50 分钟 | 约 12.5 分钟 | 约 5 分钟 |

- 还要自动填年龄的新号会更久一些；代理慢或不通时也会变长；
- 账号都走同一个出口 IP 时不要调太高，容易被 grok 拦截。号多的先用「代理池」把账号分散到多个代理，再调高并发；
- 健康检查间隔从上一轮测完开始算，两轮不会重叠；
- 刚导入的号优先测，不用等定时的那一轮测完。

### 账号类型自动识别

测活时按 grok 的订阅自动识别类型（Free / Super / Heavy），不用手选；升级、到期后下次测活会自动跟着变。

- 单买的 SuperGrok 和 X 统一订阅都能认：Lite、SuperGrok、Plus（X 统一订阅的 plus / premium / super）算 Super，SuperGrok Heavy（ultra）算 Heavy；
- 刚加进来还没测活的号显示「待识别」，测完会自动显示；
- 识别不出来时保持原来的类型，也可以在「编辑」里手动选，下次能识别时以识别结果为准。

### 清理失效账号

测活发现登录失效或被封的号会自动停用，并在状态下面标出「登录失效」或「已封禁」。点「清理失效」会列出这些号，确认后批量删除：

- 删除后不能恢复，用户的对话记录会保留；
- 「登录失效」的号换一串新 Cookie 还能用，想留着就取消勾选；
- 手动停用的号不会列进来；从 1.0.0 升级上来、之前就停用的号，要先点一次「测活」才会列进来。

### 新号自动初始化

没在 grok 填过年龄的新号，打开就会弹「您多大年纪？」，不填不能聊天。网关会在加号、测活、刷新账号列表时自动填好，填好之前显示「未初始化」，用户选不到这辆车。

- 年龄在「设置 → 新号初始化年龄」里改，**默认 20，填 0 关闭自动填写**；
- grok 几乎不允许再改，**添加账号之前先确认这个设置**；改了只影响之后的新号，未满 18 岁可能会被 grok 限制功能；
- grok 更新服务条款后，账号第一次打开会出现「服务条款和可接受使用政策的更新」页，网关会在测活时**自动替账号点确定**，不用手动处理（年龄设成 0 也会确认）。用户正好碰到这个页面时，点一下确定，等几秒刷新即可；
- 一直显示「未初始化」时，在列表里点「测活」重试，原因看网关日志里的 `[onboard]`。

### 代理池

「代理池」集中维护代理（http / https / socks5），可以给账号绑定、智能分配（挑最空闲的健康代理）或批量分配，网关定时测活并显示出口 IP。删除代理时绑定它的账号会自动改挂。

各代理上的号数不均匀时（1.2.0 及更早版本的批量智能分配会分歪），在「账号池」全选账号，点「批量分配代理 → 智能分配」就会重新摊平。

---

## 用户怎么用：选车、换车、对话跟着人走

- 用户登录后在选车页选一辆车（一个 Grok 账号），之后就是正常的 grok.com；
- 页面右侧的快捷菜单可以换车、返回选车、导出对话（Markdown / PDF）、切换主题；
- **对话记录跟着人走**：侧栏里是用户自己在所有车上的对话，换了车也都在，同一辆车上的其他用户看不到；
- **换车权在用户手里**：打开一段在别的车上的对话时不会自动换车，顶部会提示：
  - 「切到 X 号车」：切回那辆车继续聊；
  - 「搬到当前车继续」：把这段对话搬到当前车上接着聊，内容、思考过程、搜索来源、生成的图片都会带过去（**用户上传的附件带不过去**），旧链接会自动跳到新对话；
  - 原来那辆车已经不可用（号删了、失效了）时：「在当前车新开对话继续」，新对话会带上之前的聊天内容作为上下文。
- 共享账号的隐私保护：账号级的入口（照片库、项目、连接应用、账号菜单等）对用户隐藏，grok 的记忆 / 个性化强制关闭，同车用户互相看不到对话。

---

## 对接你的用户中心（审计接口）

你需要实现两个（可选三个）HTTP 接口，网关在用户登录、发消息前、对话开始生成时分别调用。**协议和 gemini-share-arxuan 一致**，两边可以共用同一个用户中心，只是模型名不同（见[模型名](#模型名)）。

| 名词 | 含义 |
| --- | --- |
| **userToken** | 你的业务系统签发给最终用户的凭证。网关不签发也不解析，只转给你的接口验证 |
| **user_id** | OAuth 接口返回的稳定用户标识，网关用它区分用户、记录对话归属 |
| **车 / 账号** | 号池里的一个 Grok 账号 |

### OAuth：验证 userToken

**调用时机**：用户在登录页提交 userToken，或打开一键登录链接时。

```
POST <OAuth 地址>
Content-Type: application/x-www-form-urlencoded       ← 注意是 form 编码，不是 JSON

userToken=<用户提交的 token 原文>
```

期望响应（HTTP 200）：

```jsonc
{
  "code": 1,                       // 1 = 成功，其他 = 拒绝登录
  "user_id": "u_42",               // 必填，稳定的用户标识
  "email": "alice@example.com"     // 可选，会展示在管理台
}
```

- `code=1` 且 `user_id` 非空 → 登录成功，会话有效期 30 天；
- 其他情况 → 登录失败。

### Limit：发消息前准入 / 限速

**调用时机**：用户每次发送消息前。**同步阻塞**：不放行，消息就不会发给 grok。

```
POST <Limit 地址>
Authorization: Bearer <userToken 原文>
Content-Type: application/json

{
  "action": "next",
  "model": "grok-fast",            // 本轮使用的模型名，见下表
  "messages": [
    { "content": { "parts": ["用户这条消息的纯文本"] } }
  ]
}
```

放行 / 拒绝：

- HTTP 200 且 `{"status": "approved"}` → 放行；
- HTTP 200 且 `status` 是其他值 → 拒绝（和 gemini 的协议一样）；
- 非 200 → 拒绝；
- 拒绝时把原因放在 `error`（或 `message` / `detail` / `msg`）里，**会作为一条回复显示给用户**，例如：

```jsonc
{ "status": "rejected", "error": "今日 grok-expert 次数已用完" }
```

典型实现：按 `user_id` + `model` 查今日已用次数，检查是否超限、关键词、并发，然后返回 `approved` 或拒绝原因。

### Notify：开始生成时计次（可选）

**调用时机**：grok 开始生成回复时（用户中途停止也算一次），异步调用。不配置就不会调用。

请求格式和 Limit 完全一样，期望 HTTP 200。返回错误只记日志，不影响用户。

### 模型名

| `model` | 对应 grok 网页版的模式 |
| --- | --- |
| `grok-auto` | Auto（没识别出模式时也按它） |
| `grok-fast` | Fast |
| `grok-expert` | Expert |
| `grok-heavy` | Heavy（只有 Heavy 账号有） |

以管理台「模型说明」页为准。限速服务里没有为某个模型名配置额度的话，等于对这个模型不限速。

---

## 业务系统对接

### 一键登录

```
GET /codetoken?logintoken=<userToken>&car=<车号>
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `logintoken` | 是 | 同 OAuth 里的 userToken |
| `car` | 否 | 车号（管理台账号列表里的车号，或虚拟车号）。可用时登录后直接进 grok，否则进选车页 |
| `shareUrl` | 否 | 登录失败时提示页跳回的地址，必须和用户来的网站同域名 |

登录失败（OAuth 拒绝或服务不可用）时不会出现输入框，而是显示一个提示页，几秒后自动跳回用户来的网站（来源网站首页；带了同域名的 `shareUrl` 就跳它）。

用法：你的业务后台拼好链接发给用户，例如 `https://你的域名/codetoken?logintoken=eyJhbGc...&car=a1b2c3d4`。

### 列出可用的车（公开选车接口）

想在自己的网站上做选车页，用这个接口取车辆列表。**不用登录、不用带任何凭证**，允许浏览器跨域直接请求：

```
GET /api/cars?page=1&page_size=100&tier=super&q=车号
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `page` | 否 | 第几页，从 1 开始，默认 1 |
| `page_size` | 否 | 每页几辆，默认 100，最多 500 |
| `tier` | 否 | 只要某个类型：`free` / `super` / `heavy` |
| `q` | 否 | 按车号搜索（包含即可） |

响应（HTTP 200）：

```jsonc
{
  "accounts": [
    {
      "name": "a1b2c3d4",      // 车号，填到一键登录链接的 car=
      "enabled": true,         // 只返回可用的车，固定为 true
      "tier": "super",         // free / super / heavy
      "has_cookies": true,     // 固定为 true
      "load_percent": 35       // 负载：0 = 额度全满，100 = 额度用完
    }
  ],
  "total": 128,                // 符合条件的总数，不是这一页的数量
  "page": 1,
  "page_size": 100
}
```

- 字段名和 gemini-share-arxuan 的 `/api/cars` 一致，只是这里多了翻页：**车超过 100 辆时要翻页取**，一直取到 `page × page_size ≥ total` 为止；
- 顺序是 Super → Heavy → Free，同类型里负载低的在前；开了虚拟车时也会列出来；
- 停用的、还没测活的、没初始化的号不会返回；停用或恢复后最多 3 秒生效；
- 不会返回 Cookie、备注这类内部信息。不想公开的话，在反向代理里限制 `/api/cars` 的访问来源。

典型用法：用户在你的网站上点某辆车 → 你的后台用这个用户的 userToken 拼出 `https://你的域名/codetoken?logintoken=<userToken>&car=<name>` → 跳转过去就直接进这辆车。

---

## 自定义快捷菜单（groklist.js）

部署目录里的 `groklist.js` 是注入到 grok 页面的悬浮快捷菜单（换车、返回选车、返回首页、导出对话、主题切换）。文件顶部是配置区，可以改菜单项开关、文案、跳转地址等。

它通过 `docker-compose.yml` 挂载进容器，**改完保存、刷新页面即生效**，不用重启。

---

## 管理接口（可选）

> 大多数情况下不需要：管理台 `/admin/` 已经覆盖全部操作。下面只给想把管理操作集成进自己系统的场景参考。

全部是 `POST /admin/<资源>/<动作>`，参数放 JSON body。先用后台密码换一个管理会话（7 天有效），之后带在请求头里：

```
POST /admin/login    {"password": "<后台密码>"}     → data.token

Authorization: Bearer <token>
```

常用接口：

```
POST /admin/accounts/list     {"page": 1, "page_size": 100, "q": "", "type": "", "status": ""}   # 账号列表（含额度），见下
POST /admin/accounts/progress                                 # 后台还剩多少个号没测完
POST /admin/accounts/import   {"text": "一行一个 Cookie"}   # 批量导入（自动去重，类型自动识别）
POST /admin/accounts/check    {"id": "..."}                  # 立即测活
POST /admin/accounts/delete   {"id": "..."}
POST /admin/accounts/cleanup  {"ids": ["...", "..."]}         # 批量删除其中已失效的号（启用中、手动停用的会跳过）
POST /admin/conversations/list  {"q": "关键词", "owner": "user_id", "limit": 50, "offset": 0}
POST /admin/conversations/get   {"id": "..."}                # 对话详情，含每条消息
POST /admin/license/status                                    # 授权状态
```

`accounts/list` 是翻页的：每页默认 100 个、最多 500 个，返回里的 `total` 是符合条件的总数。参数都可以省略：`q` 搜车号或备注；`type` 填 `free` / `super` / `heavy`；`status` 填 `enabled`（启用）/ `disabled`（停用）/ `invalid`（失效）/ `unchecked`（待测活）/ `pending`（未初始化）。从 1.1.0 或更早版本升级、自己写过脚本的，注意要翻页才能取全。

---

## 常见问题

**所有页面都返回 503**
授权校验没通过。管理台 `/admin/` 在授权未通过时仍然能登录，「授权」页会显示原因和这台服务器的出口 IP。确认 `.env` 里的 `LICENSE_KEY` 正确、出口 IP 已授权；也可以看日志：`docker compose logs grok-share-arxuan | grep -i license`。

**进得去 grok 页面，发消息一直转圈 / 提示连接丢失**
反向代理没开 WebSocket，按[反向代理配置](#用域名--https-访问反向代理配置)加上 `Upgrade` / `Connection` 两行（Nginx Proxy Manager 打开 Websockets Support）；套了好几层反代的每一层都要加。

**一进入 grok 页面就 502**
反向代理缓冲区太小，按反向代理配置调大 `proxy_buffer_size` 等几项。

**回复卡住、最后才整段出来**
反向代理没有关闭缓冲（`proxy_buffering off`）。

**账号被自动停用**
测活发现 Cookie 失效或号被封。重新登录 grok.com、导出 Cookie，用「批量导入」粘进去即可，会自动认出是哪个号并更新、重新启用。被封的号用「清理失效」删掉。

**审计接口在哪改**
管理台「设置 → 审计接口」，保存立即生效。旁边有「测试」按钮可以检查地址通不通。

**数据在哪里、怎么备份**
全部在部署目录的 `data/` 下：`data/mysql`（账号、对话记录、设置）、`data/redis`（登录会话）。备份前先 `docker compose stop`。

**查看日志 / 重启**

```bash
docker compose logs -f --tail 200 grok-share-arxuan
docker compose restart grok-share-arxuan
```

**忘了后台密码**
看部署目录 `.env` 里的 `ADMIN_PASSWORD`；改了之后 `docker compose up -d` 生效。没设置时后台密码就是授权码。
