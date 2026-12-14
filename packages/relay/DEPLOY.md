# Clef 私有中继接入

部署、TLS、桌面设置、可选防滥用参数、撤销与密钥轮换见[中文部署手册](../../deploy/relay/README.md)。桌面复制 [DEPLOY.txt](DEPLOY.txt) 的静态内容，不插入任何实际配置。

## 登记与撤销

- 远控使用 `/clef-remote`，认证后按优先级与会话 UUID 转发二进制密文，独立限流并共享撤销记录。协同 WebSocket 路由为 `/clef`，不带查询参数。传输 JSON 文本，类型见 [ports.ts](src/ports.ts)。身份、凭据和证明均不进入 URL。中继为每个连接发送带部署 ID 和新随机 nonce 的 `challenge`。电脑为每台手机登记一个连接。未配对时用临时 ID 检查可达性。
- 记 J 为 UTF-8 编码的紧凑 JSON 数组。HMAC-SHA256 密钥按十六进制解码，结果为小写十六进制。所有待签数组的首项均为 `clef-relay/v1`。电脑用根秘密签名，后续数组项依次为 `auth`、部署 ID、房间 ID、设备 ID、`computer`、nonce。手机无法取得根秘密。
- 电脑在已配对的加密直连会话内发送 `relay.grant`。15 分钟票据由根秘密签名，后续数组项为 `ticket`、部署 ID、房间 ID、设备 ID、`phone`、撤销代次、到期时间（Unix 毫秒）。长期设备密钥使用 `device` 替换 `ticket` 并省去到期时间。手机使用票据签名，后续数组项为 `auth`、nonce。过期后用设备密钥签名，后续数组项为 `renew`、新 nonce。续接最多 15 分钟。见 [auth.ts](src/auth.ts)。
- 代次从 0 开始。电脑的 `ready.revokedThrough` 初始为 -1。电脑发送 `revoke` 后，中继在 SQLite 中持久化指定设备的最高已撤销代次，断开受影响的手机，再回执 `revoked`。本机先持久化待同步项并拒绝设备，收到回执才移除待同步项。重新配对使用新密钥和更高代次。
- 引擎的 `relay.activate` 供 Wire 配对成功回调使用，`relay.paired` 接收完成双端认证的直连 WireSession。主机和设备标识分别为 `relay.roomId` 和配对用 phoneId。设备密钥由 Clef 钥匙串保存，磁盘记录只有引用、标识和代次。公网中继不处理首次配对。真机端、邀请界面和直连入口需与此回调对接。

## 密文转发

1. 手机认证后，手机的 `ready` 和电脑的 `peer.online=true` 携带相同的随机 `sessionId`。每次在线通知均重新握手，丢弃旧序号、未发送帧和密钥。发送方不指定目的地。中继通过已认证的房间、设备和当前会话寻址。
2. 双方使用 [Clef Wire 二进制分片](../wire/README.md)，每片用无填充 base64url 编码，外层仅有 `type=frame`、`sessionId`、`lane=control`、`ciphertext`。Wire 有严格的单一序号，所有分片在同一有序通道内传输。中继的独立 bulk 队列只适用于有独立序号的其他流。
3. 两个方向的第一片分别是完整的 Wire connect 和 accept。为避免公开握手内容，使用配对密钥原始字节对 J([`clef-relay/v1`, `handshake`, sessionId, 发送方角色]) 做 HMAC-SHA256，角色为 `phone` 或 `mac`。结果的 32 字节作为 ChaCha20-Poly1305-IETF 密钥，首片内容为 12 字节随机 nonce、加密的完整 Wire 握手帧及 16 字节标签。后续分片直接携带 Wire 端到端密封帧的字节流。每次连接重新协商 X25519 密钥，序号断裂或鉴别失败即关闭。引擎仅在已认证手机在线期间使用临时回环 WebSocket 复用 Wire 的握手和会话实现。
4. 业务会话通过 Wire 版本协商后再同步。手机按游标订阅，未确认操作先查 `receipt.get`。中继不缓存业务帧，不处理审批，不接触明文。中继可见连接元数据、流量时序和长度。结构化日志仅输出时间、事件名和必要的角色。
