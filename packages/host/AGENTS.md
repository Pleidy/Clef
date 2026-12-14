# @clef/host

- 入口为 `clef-host <短路径运行目录>` 或 `startHost(directory, clock)`。宿主只拥有进程、管道和 PTY。结构化会话的安全交接边界由引擎决定。
- 使用 `com.clef.host.sock`，帧为四字节大端长度加 UTF-8 JSON。`src/frame.ts` 使用 @clef/wire 的帧读写器。输入和输出的 data 是 base64，offset 按每个进程的原始字节累计。
- `claim → offer → confirm → ready → drained` 建立控制权。原控制者发送 freeze，等已接收的输入结算后拿到 frozen 水位。inputSeq 从 1 开始，包含关闭输入。管道确认写入，PTY 确认进入 node-pty 的有序写队列。PTY 关闭输入发送 EOT。
- 新代次重放未确认事件。ack 累计确认 seq 及其末尾字节偏移，超过 4 MiB 的输出以 gap 标明。退出确认触发最后一个进程的空闲计时。
- 测试和构建从 `@clef/host/ownership` 引用 ProcessRegistry，按运行登记进程组和脱组 PID，注册及 sample 时采集峰值，结束时 cleanup 并复核。仅使用定向 ps，启动时间取 lstart。
- 根目录安装工作区依赖后，包内执行 `pnpm test`。
- node-pty 1.1.0（MIT）提供 Darwin 预编译 PTY，安装脚本恢复 spawn-helper 执行权限。开发依赖固定 TypeScript 6.0.3（Apache-2.0）编译并产出声明、@types/node 24.19.5（MIT）匹配 Node 24、Vitest 5.1.2（MIT）单线程验证和虚拟时钟。
