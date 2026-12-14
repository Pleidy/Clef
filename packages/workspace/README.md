# @clef/workspace

引擎在写入轮次开始前记录基线，在执行端结束后异步捕获变更。共享目录通过临时索引写入 `refs/clef/bases/<turnId>` 和 `refs/clef/checkpoints/<turnId>`，保留原有的工作文件、暂存区和分支。非 Git 目录的对象库在引擎数据目录的 `checkpoints` 下。隔离工作树的检查点提交在独立分支上。

## Wire 操作

[命令契约](../contracts/src/session-features.ts)和[端到端示例](../engine/src/session-features/features.test.ts)适用于所有客户端。同一客户端重发相同操作 ID 和内容会得到原回执。不同内容返回冲突。用 `receipt.get` 找回已持久化的回执。

- `sessionInfo`、`projectList`、`mergePlan` 的回执带 `ref`。通过 `item.get` 按字节读完并解析 JSON。也可用 `agent.query` 的 `item` 读取。会话详情包含可用命令、消息队列、可见历史、当前工作区和产物。
- 异步操作的回执为 `accepted`，初始状态为 `pending`。同一个 `ref` 指向 `FeatureProgress`，状态随执行结果变为 `completed`、`failed` 或 `unknown`。引擎先持久化操作和领取记录，再在写事务之外运行 Git、文件操作和执行端。重启后尚未确认的外部操作需要核对，不自动重发。
- `resume` 指定 `mode: "queue"` 时忙碌会话按序排队。排队回执的 `turnId` 是 `queueEdit`、`queueRemove` 和 `queueSendNow` 所用的 `messageId`。指定 `mode: "steer"` 时在当前轮次插话，无法插话时进入队列。Codex 核对目标轮次，Claude 按用户消息 UUID 确认。停止后的队列需要显式续接。
- `changes/<turnId>` 记录执行端结束时间、检查点、合并状态和逐文件统计。`diff/<turnId>` 返回补丁。用 `undo` 预览单轮文件撤销，用 `rewind` 预览从指定轮次起的文件和上下文恢复。查看成功的预览后，使用新操作 ID 和原 `previewRef` 确认。引擎重新核对检查点并在临时索引试应用补丁。回退保留原生线程，通过保留轮次的截点继续，清空历史时开启新线程。
- `fork` 保留到所选轮为止的历史。Codex 立即核对新线程，Claude 在首次续接时带上 `--fork-session` 和 `--resume-session-at`。`compact` 等待原生压缩事件和成功结束。`sessionCommand` 仅发送执行端握手中公布的命令。
- `isolate` 将等待共享工作区的尝试转到独立分支。重试复用原工作树，以当前文件重新建立基线。`mergePlan` 按依赖顺序给出待审阅项。`worktree` 的预览与确认、或收件箱的 `merge` / `discard` 决定都会核对源和目标。目标变更后重新预览。冲突保留现场。放弃和 `archiveSession` 均保留工作树，显式 `cleanupWorktree` 只移除干净的工作树，保留分支。手机通过收件箱决定合并或放弃。
- `turnGit` 带 `sessionId`、`turnId` 和 `git`。用 `git.action` 选择 `prepare`、`generate`、`submit`、`push`、`pr` 或 `retry`。生成提交说明会按会话配置开启独立单轮。提交时提供 `branch` 和 `message`，可选 `push` 和 `pr`。共享目录只提交本轮补丁，隔离目录已有检查点提交时直接使用该提交。推送到 origin，PR 使用 gh 的默认目标分支。提交、推送、PR 分步记录，失败后使用新操作 ID 重试未完成步骤。
- `projectAdd`、`projectRename`、`projectRemove` 管理项目列表，移除项目保留文件。未指定 `projectId` 的新会话有独立临时目录。`convertProject` 可带名称、目标绝对路径和 `initGit`，更新相关会话及工作区路径，保留旧检查点和历史。
