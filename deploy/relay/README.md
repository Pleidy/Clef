# 自建 Clef 中继

准备一台 Linux 服务器和你已有备案、可以管理 DNS 的域名。将域名解析到服务器，让入口代理接收 HTTPS 和 WebSocket 连接。使用 Caddy 自动签发证书时同时开放 HTTP 和 HTTPS。所有示例都用 `relay.example.com`。仅在服务器的私有配置和 Mac 的中继设置里填写实际值。代码、构建上下文、工单、聊天、命令行参数和 URL 都不应包含口令。

一套部署运行一个 Node 进程，独占 SQLite 和专用 Unix 套接字。公网只开放代理的 `/clef` 和 `/clef-remote` 路径，后者使用独立限流和 256 KiB 二进制帧。两者共用同一套接字和撤销表，Nginx 关闭代理缓冲。不要接入 Blurt 或其他开放转发入口。代理应直接接收公网连接、覆盖来源头。不要启用请求转储或记录 URL、请求头和 WebSocket 载荷。

## 1. 在服务器上生成部署口令

首次安装时以管理员身份运行以下命令。它将 32 字节随机数直接写入新文件，已有文件不会被覆盖。后续构建或升级无需重新生成。

```sh
(umask 077
 set -C
 secret=$(openssl rand -hex 32) && printf 'CLEF_RELAY_SECRET=%s\n' "$secret" > /etc/clef-relay.env)
```

保持文件权限为 0600，禁止 shell 跟踪。通过受保护的私有通道把口令交给 Mac 管理员。不要输出文件内容、容器环境或渲染后的 Compose 配置。

## 2. 任选一种启动方式

### Docker Compose 和 Caddy

需要 Docker Engine 和 Compose 插件。以下命令从仓库根目录执行。将 [Caddyfile](Caddyfile) 复制到服务器私有路径，编辑其中的站点名。示例独占 Web 入口，如果已运行反向代理，请使用下文的 systemd 方式并合并代理配置。

```sh
install -d -m 0700 /etc/clef-relay
install -m 0600 deploy/relay/Caddyfile /etc/clef-relay/Caddyfile
# 编辑 /etc/clef-relay/Caddyfile 的站点名后再启动
docker compose -f deploy/relay/compose.yaml up -d --build
docker compose -f deploy/relay/compose.yaml ps
```

[Dockerfile](Dockerfile) 固定 Node 24.23.0，以非 root 的 node 用户运行。只有 Caddy 映射公网端口。中继通过共享卷内的 Unix 套接字接收请求。保留同一个 Compose 项目和 `state`、`tls` 卷，升级时重复执行启动命令。不要删除卷或同时启动多个副本。

### systemd 和已有反向代理

安装 Node 24.23.0，确保带有内置 SQLite。为服务准备独立的无登录用户 `clef-relay`。从仓库根目录以构建用户执行下列命令。部署目标目录需为空，构建用户可写。更新时在新目录构建后切换程序，保留状态目录和环境文件。

```sh
npx --yes pnpm@10.34.10 install --frozen-lockfile
npx --yes pnpm@10.34.10 --filter @clef/relay build
npx --yes pnpm@10.34.10 --filter @clef/relay deploy --legacy --prod /opt/clef-relay
```

检查 [clef-relay.service](clef-relay.service) 中的 Node 路径和代理服务组。示例用 `caddy`，使用 Nginx 时改成实际的工作进程组。确保服务用户可读取程序和依赖。以管理员身份执行以下命令。

```sh
install -m 0644 deploy/relay/clef-relay.service /etc/systemd/system/clef-relay.service
systemctl daemon-reload
systemctl enable --now clef-relay.service
systemctl is-active clef-relay.service
```

- 使用 Caddy 2 时将 [Caddyfile](Caddyfile) 合并到服务器的配置，修改站点名，执行 `caddy validate --config /etc/caddy/Caddyfile` 后执行 `systemctl reload caddy`。Caddy 负责申请和续期证书。
- 使用 Nginx 时先准备匹配域名的完整证书链、私钥及续期任务。把 [nginx.conf](nginx.conf) 示例放入 http 配置，修改站点名与证书路径，执行 `nginx -t` 后执行 `systemctl reload nginx`。代理读超时应覆盖 30 秒的心跳间隔。

## 3. 在 Mac 验证和使用

1. 打开「设置 → 手机与中继」，填 `wss://relay.example.com/clef` 对应的实际 WSS 地址和 64 位十六进制口令。保存后，桌面把口令交给 系统钥匙串，设置文件只保存地址及引用。引擎自动出站连接。未配置地址或引用时不连接。
2. 点「测试连接」。成功时显示中继路径和一次新连接到登记成功的耗时。拒绝登记时核对口令，网络错误时检查 DNS、证书链、路径、升级头、代理用户的套接字权限和服务状态。不要把原始错误或域名发到工单。
3. 手机须先在同一 Wi-Fi 或可直达的组网完成双端确认。电脑只通过已配对的加密会话下发地址和专属凭据。邀请不含中继配置。离家前关掉 Wi-Fi，实际打开一条待办并验证重连。当前中继包提供配对回调与模拟端联测，真机操作还需接入配对界面和手机端。
4. 在中继设备列表中选中目标手机，点「撤销手机」并确认。主机立即断开该设备，离线时显示「主机已拒绝，中继待同步」。引擎会重试直至中继持久化撤销代次并回执。离线手机已有缓存无法远程抹除。重新使用该设备需要重新配对。

## 4. 轮换和维护

轮换时在服务器私有目录中按第 1 步生成一个**新**文件，使用新的随机值，保留自选的限额行与 0600 权限。用新文件原子替换环境文件。systemd 部署执行 `systemctl restart clef-relay.service`，Compose 部署执行 `docker compose -f deploy/relay/compose.yaml up -d --force-recreate relay`。现有连接中断，旧电脑证明、手机票据和续接凭据均失效。不要恢复旧口令。逐台在 Mac 的中继设置重新保存新口令，再通过近处加密连接为手机重新下发凭据或重新配对。

保留 `/var/lib/clef-relay/relay.sqlite` 所在目录或对应卷。它包含部署 ID 和每个房间中每台设备撤销到的最高代次。不要回滚撤销记录。状态丢失会生成新的部署 ID，所有设备需要重新领凭据。换址前先让手机经可用的直连通道接收新地址。若旧址已失联，请在近处重新同步。

服务输出 JSON 行，只含时间、事件和必要的角色。来源和房间的资源限制默认生效，只约束传输，不限制任务数量。需要时在服务器私有环境文件中逐项设置正整数，按轮换时的方式重启或重建进程。

| 可选环境变量 | 含义 |
| --- | --- |
| `CLEF_RELAY_SOURCE_ATTEMPTS` | 同一来源 6 秒内待认证和失败的尝试数，默认 8 |
| `CLEF_RELAY_HANDSHAKES` | 同时待认证的连接数，默认不另设全局上限 |
| `CLEF_RELAY_ROOM_CONNECTIONS` | 每房间电脑与手机连接的总数，默认 16 |
| `CLEF_RELAY_ROOM_BYTES` | 每房间排队和正在写出的 JSON 字节总数，默认 524288（512 KiB），超额断开接收端 |
| `CLEF_RELAY_REMOTE_ROOM_BYTES` | 远控每房间默认 2097152（2 MiB），优先淘汰最旧视频，可靠队列超限断开 |

鉴权消息在 6 秒内完成，最长 1024 字节。单条中继消息上限 64 KiB。每 30 秒进行 WebSocket ping，下次心跳仍未收到 pong 就断开。手机租期为 15 分钟，过期后可凭专属设备密钥回应新挑战。中继不保存、不回放业务消息。续传使用手机保存的业务游标和操作 ID。详见[接入约定](../../packages/relay/DEPLOY.md)。
