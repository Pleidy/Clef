# Clef 桌面版 v2 · 主会话

标准窗 1440 × 900 @2x（2880 × 1800），小窗 860 × 580 @2x（1720 × 1160）。

| 页面 | 中文浅色 | 中文深色 | 英文浅色 |
| --- | --- | --- | --- |
| 主会话总览 | [Run 分组、进度与子会话名单](01-overview-zh-light.png) | [三级树、待处理事项与最近回传](01-overview-zh-dark.png) | [执行端、模型和工作树分行](01-overview-en-light.png) |
| 依赖图 | [三个并行子会话汇入端到端回归](02-dependencies-zh-light.png) | [用实线和虚线区分已满足和未满足的依赖](02-dependencies-zh-dark.png) | [选中排队节点，右栏列出前置会话和审批](02-dependencies-en-light.png) |
| 批量操作 | [交叉审查、全部合并、结案与全部停止](03-batch-zh-light.png) | [区分四个已完成会话与三个待合并工作树](03-batch-zh-dark.png) | [目标分支、检查总数和五个文件的增删统计](03-batch-en-light.png) |
| 外部主会话 | [Claude Code 来源与 Run 06 的三个子会话](04-external-zh-light.png) | [区分索引范围提问与事件回放失败](04-external-zh-dark.png) | [外部主会话 ID 与回传记录](04-external-en-light.png) |
| 总览小窗 | [收起右栏，保留待处理计数与派发入口](01-overview-zh-light-small.png) | [折叠原生子代理，保留进度和合并状态](01-overview-zh-dark-small.png) | [紧凑名单与完整输入标签](01-overview-en-light-small.png) |

侧栏选中主会话，按 Run 展开子会话。锁标识子会话下的只读原生子代理。历史 Run 02 标明「修复时区偏移」被 Run 03 复用，两个 Run 分别计数。

内建主会话的输入框默认显示「完全访问」。外部主会话按 master_session_id 归组，主区下方展示回传给 Claude Code 的结果。
