# Clef 桌面版 v2 · 子会话对话

标准窗为 1440 × 900 @2x（2880 × 1800 像素），小窗为 860 × 580 @2x（1720 × 1160 像素）。

| 场景 | 中文浅色 | 中文深色 | 英文浅色 |
| --- | --- | --- | --- |
| 执行中 | [主会话派发与内联差异](01-conversation-zh-light.png) | [增删行号、命令输出与运行状态](01-conversation-zh-dark.png) | [执行端回复、测试结果与输入工具栏](01-conversation-en-light.png) |
| 原生子代理 | [展开只读线程与文件读取记录](02-agents-zh-light.png) | [层级连线、锁和折叠状态](02-agents-zh-dark.png) | [子代理耗时、用量和结论](02-agents-en-light.png) |
| 同组切换 | [从面包屑查看同一 Run 的子会话](03-switcher-zh-light.png) | [区分当前项、悬停项和待合并项](03-switcher-zh-dark.png) | [按执行端、模型和状态辨认同组任务](03-switcher-en-light.png) |
| 结果回传 | [回传目标、检查结果与待合并工作树](04-handoff-zh-light.png) | [完成状态、Run 进度与后续指令](04-handoff-zh-dark.png) | [回传摘要、文件统计和分支](04-handoff-en-light.png) |
| 执行中 · 小窗 | [保留派发来源与关键改动](01-conversation-zh-light-small.png) | [展开差异、收起命令输出](01-conversation-zh-dark-small.png) | [紧凑路径与完整权限标签](01-conversation-en-light-small.png) |
| 原生子代理 · 小窗 | [只读区与指令接收方](02-agents-zh-light-small.png) | [读取片段与两条线程](02-agents-zh-dark-small.png) | [保留线程结论与子会话输入框](02-agents-en-light-small.png) |
| 同组切换 · 小窗 | [收起右栏后从顶栏切换](03-switcher-zh-light-small.png) | [四个子会话与当前项标记](03-switcher-zh-dark-small.png) | [双行显示任务名与模型](03-switcher-en-light-small.png) |
| 结果回传 · 小窗 | [紧凑回传卡与追加指令](04-handoff-zh-light-small.png) | [区分已完成与待合并](04-handoff-zh-dark-small.png) | [左栏长标题省略，路径保留全名](04-handoff-en-light-small.png) |

「Atlas 发布准备」在 Run 03 下派发「修复时区偏移」。左栏的三级树与对话中的只读区对应，底部指令始终发给子会话，默认权限为「完全访问 / Full access」。回传后 Run 进度从 1/4 变为 2/4，端到端回归仍在排队，等待「校验日期格式」完成，修复分支仍待合并。

标准窗左栏 272、顶栏 56、右栏 304，对话居中且最大宽度 720。小窗左栏 248、顶栏 48，收起右栏。
