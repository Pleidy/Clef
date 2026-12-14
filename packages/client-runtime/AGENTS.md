# @clef/client-runtime

- 入口 `src/index.ts` 按主机持有连接、缓存和发件箱。切换连接时废弃旧订阅。离线只有文字可以入队，已发送的请求先查回执。
- `src/ports.ts` 声明宿主接口。`src/orchestration.ts` 给两个本地客户端共用。引擎按消费者、目标和游标提供有序投递，到期发送带剩余数的 expired 帧。已应用游标确认消费，重连可重放未确认结果。item 引用未指定偏移时由引擎定位失败尾部。
- `src/local.ts` 通过 @clef/wire 连接 clefd，使用 @clef/contracts 的握手、命令和回执。桌面渲染进程和手机不导入它。
- 无外部运行时依赖。精确锁定 TypeScript 6.0.3（Apache-2.0，编译）、@types/node 24.19.5（MIT，本机接口类型）和 Vitest 5.1.2（MIT，单线程及虚拟时钟）。
- 根目录安装工作区依赖后，包内执行 `npm run build && npm test`。
