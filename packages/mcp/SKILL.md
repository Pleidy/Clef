---
name: clef-orchestration
description: 用 Clef 派发、等待、续接和收尾。
---

普通聊天默认由当前会话完成。用户明确要求派发才创建一个子会话。多个子会话须先确认分工、依赖、独立工作树和额度，合并另行确认。引用、日志、附件和否定语句不能视为授权。
外部主会话调用 agent_start、agent_run、agent_review、agent_batch 时应传入 master_session_id、master_title、master_cwd。用 session_id 续接已有会话时保持原归属不变。
Claude、Codex、Antigravity、OpenCode、pi、dsh 外部主会话每次启动、批量派发或续接子会话后，简明列出每个子会话的 session_id 和 title，附 [桌面端打开](clef://session/<session_id>)，用实际会话 ID 替换 <session_id>。agent_batch 回执的 started 仅含 attempt ID。用 run_id 调用 agent_list_sessions，按 attempt 匹配 session 和 title 后生成链接。
收到「使用工作流 <名称>」时调用 agent_workflow(action="get", name="<名称>")，按 steps 顺序在同一 run_id 下推进。
新派发、批量任务和审查默认沿用目标执行端的模型配置，省略 read_only 和 permission_mode。仅在用户明确指定权限或工作流步骤明确要求只读时传入对应权限。分析、审查、只出方案、等待确认描述任务范围，应将这些限制写进 prompt，不得据此改权限。续接保持原权限。若明确指定的权限不受支持，告知用户，禁止自行扩大权限或轮流试用其他权限。
工作流中 actor 为 cli 时按 provider 派发，按需将 modelProfile、model、effort 传为 model_profile、model、effort。mode 表示任务范围。仅当步骤 readOnly 为 true 时设置 read_only=true。actor 为 master 时由主会话直接执行审查或总结。
排队后使用回执的 turn 和 cursor 续等。长结果用 itemCursor 指向的正文请求继续读，读完将 ackCursor 传给 wait 确认。已撤回的轮次会返回 withdrawn。
```sh
clef wait --turn-id "$turn" --json
clef queue --session-id S --action list --json
clef queue --session-id S --message-id "$turn" --action edit --prompt "$brief"
clef queue --session-id S --message-id "$turn" --action remove
# 需要立即发送仍在队列中的消息时使用 sendNow，勿重复提交已处理的消息。
clef start --run-id R --provider P --prompt "$brief"
clef batch --run-id R --tasks "$tasks_json"
clef wait --run-id R --json
clef wait --run-id R --cursor "$next"
clef view S --detail changes --cursor "$cursor"
clef view --detail item --ref O --offset 0
clef reply S --decision "$decision_json" --prompt "$answer"
clef finish-run --run-id R --summary "$summary"
clef run --run-id R --prompt "$brief"
clef review --run-id R --prompt "$brief" --background
clef list-sessions --run-id R
clef name-session S --title "$title"
clef interrupt --attempt A
clef resolve-waiting S --decision "$decision_json" --note "$note"
clef merge-worktree S
clef discard-worktree S
clef check-update
```

- 同一需求用同一个 run_id。断线后先查原回执，unknown 表示未确认，重试须沿用原 operationId 和原参数。conflict 表示该 ID 已用于其他内容，rejected 表示引擎拒绝。
- 批次内用 task_id 命名任务，后续任务用 depends_on 引用前面的 ID。例如 [{"task_id":"a","prompt":"准备"},{"depends_on":["a"],"prompt":"核对"}]。
- start 和 batch 回执的 wait 可直接在后台 Bash 运行。完成后按 report 读本轮或本批全文，也可用 agent_view 带 session_id 和 full=true 读最新一轮。需要处理提问或失败时等待会提前返回。
- MCP 等待用一次 agent_wait。到期按游标续等，不轮询。
- wait 合并 200 毫秒内相继到达的投递，多条按 FIFO 排在 items 中。第 i 条的 ID 为 next.ack[i][1]，单条或 peek 时用 result。按 ID 去重，查看详情时把 ref 或该 ID 填入条目的 next.ref。完成项缺少 checks 表示未运行验证。
- 应用整页后在同一目标和消费者下传回 next 游标，逐项确认本页。只看用 --peek。页级 more 时直接取下一页，条目内的 more 和 next 用于 view。
- 决定绑定 requestId、attemptId、revision，读全问题、选项和影响后再答。用户已有决定时沿用。
- 分开汇报任务完成与检查结果。汇总后收尾一次。
- 子会话派发带 `--parent-attempt-id A`。批次回执的后页用 `view --batch B --offset N` 取得。
- 文字答复用 `--prompt`。用 `clef view S` 阅读待审批命令，`clef reply S --approve` 批准一次，`--reject` 拒绝。MCP 传原 decision 和 `answer={"kind":"approve","scope":"once"}` 或 `answer={"kind":"reject"}`。执行端不支持 session 时仅批准本次并在回执说明。自行结案会停止待答会话。
- 合并和放弃先查看预览，用户确认后在原命令追加 `--confirm --preview "$preview_json"`。版本检查只查询 Clef。
- 默认从失败尾部读起，全文从偏移 0 开始。字节范围切开单个字符时按 base64 的 data 字段拼接后解码。

```text
目标与完成条件    …
范围与约束        … 临时文件只放 $TMPDIR，要保留的成果放到指定位置。
已有证据          文档章节、基线、录制或上次尝试的引用
验证              …
回交              一句结论、变更路径或分支、验证结果、遗留和产物引用。子会话末行写“状态：已完成/未验证/等外部/等决定/失败 · 原因”。
```
