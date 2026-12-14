# @clef/store

Clef 的本地事件存储。运行时只用 Node 内置模块。给每个独立的 2.x 数据目录创建一个实例，由 clefd 共享。数据库固定为目录内的 `clef.sqlite`，从 `user_version = 1` 开始管理自己的 schema，不查找或导入 1.x 数据。

## 独立验证

根目录安装工作区依赖后，在本目录运行。

```sh
node probe.ts
npm run typecheck
npm test
```

`probe.ts` 在内存数据库中创建 FTS5 虚表、写入并执行 MATCH。本机实测结果如下。

| Node | SQLite | FTS5 |
| --- | --- | --- |
| v22.20.0（本机） | 3.50.4 | 通过 |
| v24.23.0（固定版本，Darwin arm64） | 3.54.1 | 通过 |
| v24.24.0（npm 的 node 包，单独探测） | 3.54.1 | 通过 |

最终随应用打包的 Node 24 二进制未核实，打包时用它执行同一探测。全文搜索和中文分词属后续搜索模块。

开发依赖精确锁定。TypeScript 6.0.3（Apache-2.0）检查可由 Node 擦除类型的源码，@types/node 24.19.5（MIT）提供目标运行时的 SQLite 和工作线程声明，Vitest 5.1.2（MIT）提供单测试线程、虚拟时钟和断言。提交根目录的 pnpm-lock.yaml。

## 写入与恢复

- 从 `src/index.ts` 调用 `await openStore(directory, clock?)`。工作线程持有唯一的 WAL 写连接和独立只读连接。每次读取只看到已提交数据。结束时 `await store.close()` 排空队列并等待线程退出。
- `commit(command)` 在首条普通命令到达后调度 16 ms 的合并窗口。`commit(command, 'control')` 和所有 Decision 变更立即按入队顺序提交。每个批次一个事务，每条命令一个保存点。事件、投影、回执、outbox、投递、游标和决定同进同退。
- `target` 标识目标，`content` 必须包含调用方完整的原始命令内容。摘要包含 content、decision、confirmEffectId，对对象键排序后计算 SHA-256。纯逻辑生成的事件、投影等不参与摘要。相同 OperationId 和输入复用原回执，目标或输入变化报冲突。
- `claim()` 先持久化 sent，再交给调用方发出。重启后用 `effects('sent')` 向宿主核对，避免盲目重发。结果命令带 `confirmEffectId` 转为 confirmed。回执保证引擎持久接收，外部执行结果仍需核实。
- Decision 由 requestId、attemptId、revision 定位。新修订取代更早的待答版本。停止或切换尝试时提交 endAttempt。过期时间为毫秒时间戳。只有首个有效回答写入变更，后来者收到 accepted 为 false 的回执及已有决定。送达确认用 deliver。
- 收件箱按 inbox 和 consumer 分开消费。`peek` 不确认，`consume` 原子取走队首，`acknowledge` 只确认该消费者当前队首的指定 ID。订阅水位按 host、stream、generation 隔离，只前进。
- `await store.snapshot()` 排空先前写入，工作线程暂停处理后续消息，用 SQLite backup 生成独立快照，再恢复处理队列并返回文件路径。更新协调者负责试运行期间停接新单及失败后的版本切换。快照只含 SQLite 数据。

## 文件保留与计量

`usage()` 按数据库、WAL、outputs、indexes、attachments、diagnostics、snapshots、worktrees 返回文件字节数，reclaimable 是其中可回收的部分。由输出或搜索模块把可丢弃文件写到 `cachePath(directory, file)`，随后用 `registerCache(file, owners)` 登记全局唯一的文件 ID 和初始引用。后续用 `reference(id, owner, active)` 更新引用。

启动时自动回收，也可用 `collect()` 立即回收并取得释放的文件字节数。仅处理已登记且无引用的临时分块、过期回放缓存和可重建索引。未登记的文件、历史、附件、工作树、快照、恢复水位和回执均保留。

## 负载测量

Vitest 在独立临时目录验证 17 个同根会话的 68 笔操作。20 个混合会话共提交 120 笔操作，涵盖投递、审批、外部副作用和游标。测试输出队列峰值（入队至收到回执的命令数）、最长排队时间（入队至工作线程开始处理批次）、调用线程事件循环最大延迟及 WAL 文件增长量。合并窗口用虚拟时钟推进，性能数据取实际单调时钟和磁盘计数，未设置性能门槛。
