# @clef/wire

Clef 的 Node 端传输包。入口是 `src/index.ts`，业务消息使用 `src/ports.ts` 的 JSON 类型。根目录安装工作区依赖后，包内可运行 `pnpm typecheck`、`pnpm build` 和 `pnpm test`。

## 接入

- 本机使用 `listenUnix(path, options)` 和 `connectUnix(path, options)`。传入 Clef 专用用户目录内的短路径，预留同目录下 27 字节的私名。私名绑定后设为 0600，公共名为独占创建的相对符号链接。只接管本用户的 Clef 格式旧链接，两次探测均须得到连接被拒或目标不存在。超时、无权限或身份变化均停止接管。接管使用原子重命名，最后复核和重命名之间仍有系统调用间隙。关闭只清理由本监听者发布的名称，不清理上任的私名。
- 手机连接使用 `listenWebSocket({host, port, macId, keyFor, pairing, onSession, onMessage})`。端口传 0 时读取返回的 `port`。客户端用 `connectWebSocket(url, {macId, phoneId, key, onMessage})`，首次配对把 `key` 换成 `pairing`。主机在加密问候到达时再核对一次 `keyFor(phoneId)`。断开后由连接管理方重新发起握手。
- 服务端 `onSession` 和客户端连接 Promise 在问候成功后交付会话。调用 `session.send(json, gzip)` 发送，`onMessage(json, session)` 接收。调用 `session.close()` 断开，`session.closed` 表示会话失效。监听者的 `await close()` 等待服务端停止。
- Mac 为每个邀请建立一个 `new Pairing({role: 'mac', onCheck, activate}, clock)`，由邀请通道传递 `invitationKey`。手机建立 `new Pairing({role: 'phone', invitationKey, onCheck, save}, clock)`。同一码重试复用同一实例，撤销或更换邀请调用 `cancel()`。二维码邀请 120 秒内有效，复制链接 10 分钟内有效，开始配对后最多核对 120 秒，Mac 同时只处理一个新手机，最多应答 8 次。手机连续 3 次未进入核对即作废。
- `onCheck` 提供六位字符串 `code` 和本次连接的 `confirm()`、`cancel()`。两端各自明确确认。手机 `save(key, signal)` 写入成功才发回执，Mac 验证通过才调用 `activate(phoneId, key, signal)`。调用方负责钥匙串写入、响应取消信号和保存完成后再兑现 Promise。断线、超时及取消均清空待确认状态。

## 传输层 v1 字节约定

传输握手和加密测试向量使用独立版本。连接建立后再按 contracts 的 PROTOCOL_VERSION 协商应用层版本。

长度前缀是大端 u32，最高位标记 gzip，低 31 位表示后续正文的字节数。正文是紧凑 UTF-8 JSON，可整体 gzip。长度上限同时作用于压缩前和压缩后。问候完成前只接收握手，外帧禁压缩，正文最多 1024 字节，监听端等待传输握手最多 6 秒，进入人工核对后按配对时限处理。WebSocket 最多同时处理 16 个传输握手，Unix 连接不占用该名额。之后由 `maxFrameBytes` 设置内外帧正文上限，省略时使用前缀可表示的最大长度。WebSocket 二进制消息按顺序拼成相同的字节流，每片最多 1028 字节，禁用 permessage-deflate。业务消息封装为 `["data", json]`。

下文 J 表示 JSON.stringify 后编码成 UTF-8，B 表示带填充的标准 Base64。P 为 `com.clef.next.wire`，V 为数字 1。本机发送 `["hello",P,min,max]`，收到 `["hello",P,V]` 后开始业务。版本不相交时回复 `["incompatible",P,V,V]` 并断开。

1. 双方每次重新生成临时 X25519 密钥对。手机发 F = `["connect",P,min,max,macId,phoneId,B(phonePublic),commitment]`。配对时手机随机生成 32 字节 R，承诺为 B(SHA256(R))，重连时承诺为 null。
2. Mac 构造 A = `["accept",P,V,B(macPublic)]`。T = B(SHA256(J([F,A])))。双方用原始 32 字节公钥做 X25519 并拒绝全零共享值。以共享值为 IKM、32 字节邀请密钥或已配对密钥为盐、J([P,V,role,purpose,T]) 为 info，按 HKDF-SHA256 各派生 32 字节。角色为 mac 和 phone，traffic 用于该角色发送，mac 的 proof 专用于证明。
3. Mac 在 A 末尾追加 B(HMAC-SHA256(proof, UTF8(T))) 后发出。手机验证通过才发送首个密封问候 `["hello",B(R)]`，重连时第二项为 null。密封格式为 `["sealed",十进制序号字符串,B(密文与16字节标签拼接)]`。ChaCha20-Poly1305-IETF 的明文为带长度前缀的完整内帧，业务压缩在密封前完成。AAD 为 J([P,V,发送角色,序号字符串])。nonce 为 4 个零字节加大端 u64 序号。两方向分别从 0 开始，序号不连续或鉴别失败即销毁连接。
4. 配对时 Mac 验证承诺后发 `["check"]`。双方取 SHA256(J([P,V,"check",T,B(R)])) 的头 4 字节为大端无符号数，模一百万，左补零至 6 位。Mac 确认后生成新的 32 字节 K 并发 `["key",B(K)]`。手机丢弃核对前的换钥，核对后可暂存至确认。保存后发 `["saved",B(HMAC-SHA256(K,J([P,V,"saved",T])))]`。Mac 验证回执并启用后发 `["hello"]`。已配对重连直接回复该问候。

[跨实现向量](fixtures/crypto-test-vectors.json) 仅含公开合成材料。X25519 与 AEAD 结果由本机 libsodium 1.0.22 独立生成，Node 测试逐帧核对。手机端可使用 [crypto_scalarmult](https://doc.libsodium.org/advanced/scalar_multiplication) 和 [crypto_aead_chacha20poly1305_ietf 的 combined 模式](https://doc.libsodium.org/secret-key_cryptography/aead/chacha20-poly1305/ietf_chacha20-poly1305_construction)。派生遵循 [RFC 5869](https://www.rfc-editor.org/rfc/rfc5869.html)。Hermes 真机互通和独立协议安全审计尚未完成。

## 依赖

运行时仅引入 ws（MIT）提供 WebSocket 客户端和服务端。加密和压缩使用 Node 内置模块。开发依赖 typescript（Apache-2.0）用于构建和类型检查，@types/node、@types/ws（MIT）提供接口声明，vitest（MIT）用于单线程测试与虚拟时钟。
