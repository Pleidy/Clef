# 项目文件、搜索和导出

[公开契约](../../../contracts/src/files.ts)由 `WireFrame` 校验。[端到端用例](wire.test.ts)展示 Unix 连接的完整调用。

## 查询

发送 `{type:"files.query", requestId, query}`，按同一 requestId 接收 `files.page` 的 result。错误返回 `{kind:"error", reason}`。列表和搜索用 offset、limit 和 more 分页。项目操作传 sessionId，可指定 turnId 选取当时的项目或隔离工作树。path 使用项目相对路径。

| query.kind | 参数与结果 |
| --- | --- |
| `search` | text 逐字匹配会话标题、输入、回答、工具和改动路径。可传 sessionId 缩小范围。命中含 sessionId、turnId、source、上下文及可用的 path。 |
| `files.search` | 当前文件路径和文本内容。line 和 column 从 1 开始。turnId 表示选中的工作区上下文。历史变更的归属使用 `search`。 |
| `files.list` | path 默认项目根。返回子目录和文件的相对路径。 |
| `files.read` | path、字节 offset 和 maxBytes。data 为 Base64。nextOffset 为 null 时已到文件尾。 |
| `editors.list` | 返回检测到的 id、name。探测只检查可执行文件。 |

搜索线程按需读取已提交的事件，用水位增量更新会话。项目查询核对目录、忽略规则和文件标识，只为变更文件重新分词。准备好的批次逐个交给存储线程，主库提交无需等待整轮索引。索引位于 `indexes/search.sqlite`，首次查询或缓存清理后从历史重建。

## 命令

普通 `command` 的 body 使用下列 kind。重试沿用 operationId，产物取 `receipt.result.ref`。

| body.kind | 参数与结果 |
| --- | --- |
| `editor.open` | editor 为探测到的 id。可传 path 和 line，省略路径时打开项目。 |
| `file.reveal` | 在访达中定位项目内的 path。 |
| `attachment.save` | name 和 Base64 的 data。将返回的 ref 放入 dispatch 或 resume 的 attachments 数组，引用与轮次一同持久化。 |
| `session.export` | sessionId 和 format（markdown 或 json）。includeTools、includeAttachments 默认开启。含附件的 Markdown 输出 ZIP，内有 session.md 和相对链接；JSON 内嵌 Base64。 |
| `diagnostics.export` | 导出版本、资源计数、以包内编号关联的状态与事件顺序，以及各执行端的检测状态、能力声明和最近一次失败的诊断信号。主目录显示为 `~`。不导出凭据、环境变量、消息和原始日志。 |
| `export.reveal` | 用导出回执的 ref 在访达定位文件。 |

两种导出可以用 destination 指定绝对路径。省略时分别保存到引擎数据目录下的 exports 和 diagnostics。文件已存在时返回 already-exists。会话导出保留用户内容，分享前请检查正文、工具输出及附件。
