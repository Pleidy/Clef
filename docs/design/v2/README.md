# Clef 桌面版 v2 · 设计总览

[打开总览图](index-zh-light.png) · 49 个页面，另有 24 个小窗视图。每个视图提供中文浅色、中文深色和英文浅色，共 219 张页面图。

## 设计原则

- **始终显示归属**。侧栏、面包屑和派发消息沿用同一条路径。右侧面板显示当前 Run 的进度、同组子会话与所选工作树。
- **为阅读留出空间**。标准窗为 1440 × 900，左栏 272、顶栏 56、右栏 304，对话栏居中且最宽 720。860 × 580 小窗收起右栏，左栏 248、顶栏 48。均按 @2x 输出。
- **区分状态和操作**。紫色用于主操作、选中和焦点。状态点配文字，未读数、等待你处理的请求和待合并工作树分别计数。命令和差异可折叠，输入框停靠底部，权限默认显示「完全访问 / Full access」。

## 主会话如何管理子会话

1. **主会话**可以由 Clef 内建，也可以来自 Claude Code、Codex、CLI 或手机。按 `master_session_id` 归组，来源显示在一级节点行尾。无归属的任务单列到「独立会话」。
2. **子会话**在主会话下按 `run_id` 分组。每个 Run 对应一次需求，同一子会话可跨 Run 复用，依赖关系决定执行顺序。结果回传至主会话，完成执行后仍可待合并。
3. **原生子代理**位于所属子会话下，锁表示只读。查看原生线程时，输入框仍向所属子会话发送指令。

例如「Atlas 发布准备 › Run 03 › 修复时区偏移」复用 Run 02 的子会话。修复回传后进度为 2/4，端到端回归仍等待日期校验完成。三项前置任务全部完成后，回归才开始运行。

## 页面索引

编号与总览图对应。点击缩略图查看中文浅色原图，点击目录标题查看逐图设计要点。

### [00 设计系统](00-system/README.md)

| 页面 | 标准窗 | 小窗 |
| --- | --- | --- |
| 00.01 基础样式 | <a href="00-system/01-foundations-zh-light.png"><img width="280" src="00-system/01-foundations-zh-light.png" alt="基础样式中文浅色"></a><br>[中文深色](00-system/01-foundations-zh-dark.png) · [英文浅色](00-system/01-foundations-en-light.png) | — |
| 00.02 控件与数据 | <a href="00-system/02-components-zh-light.png"><img width="280" src="00-system/02-components-zh-light.png" alt="控件与数据中文浅色"></a><br>[中文深色](00-system/02-components-zh-dark.png) · [英文浅色](00-system/02-components-en-light.png) | — |
| 00.03 对话与审阅 | <a href="00-system/03-conversation-zh-light.png"><img width="280" src="00-system/03-conversation-zh-light.png" alt="对话与审阅中文浅色"></a><br>[中文深色](00-system/03-conversation-zh-dark.png) · [英文浅色](00-system/03-conversation-en-light.png) | — |

### [01 应用外壳](01-shell/README.md)

| 页面 | 标准窗 | 小窗 |
| --- | --- | --- |
| 01.01 工作区 | <a href="01-shell/01-workspace-zh-light.png"><img width="280" src="01-shell/01-workspace-zh-light.png" alt="工作区中文浅色"></a><br>[中文深色](01-shell/01-workspace-zh-dark.png) · [英文浅色](01-shell/01-workspace-en-light.png) | <a href="01-shell/01-workspace-zh-light-small.png"><img width="218" src="01-shell/01-workspace-zh-light-small.png" alt="工作区小窗中文浅色"></a><br>[中文深色](01-shell/01-workspace-zh-dark-small.png) · [英文浅色](01-shell/01-workspace-en-light-small.png) |
| 01.02 会话树状态 | <a href="01-shell/02-tree-zh-light.png"><img width="280" src="01-shell/02-tree-zh-light.png" alt="会话树状态中文浅色"></a><br>[中文深色](01-shell/02-tree-zh-dark.png) · [英文浅色](01-shell/02-tree-en-light.png) | — |

### [02 主会话](02-master/README.md)

| 页面 | 标准窗 | 小窗 |
| --- | --- | --- |
| 02.01 主会话总览 | <a href="02-master/01-overview-zh-light.png"><img width="280" src="02-master/01-overview-zh-light.png" alt="主会话总览中文浅色"></a><br>[中文深色](02-master/01-overview-zh-dark.png) · [英文浅色](02-master/01-overview-en-light.png) | <a href="02-master/01-overview-zh-light-small.png"><img width="218" src="02-master/01-overview-zh-light-small.png" alt="主会话总览小窗中文浅色"></a><br>[中文深色](02-master/01-overview-zh-dark-small.png) · [英文浅色](02-master/01-overview-en-light-small.png) |
| 02.02 依赖图 | <a href="02-master/02-dependencies-zh-light.png"><img width="280" src="02-master/02-dependencies-zh-light.png" alt="依赖图中文浅色"></a><br>[中文深色](02-master/02-dependencies-zh-dark.png) · [英文浅色](02-master/02-dependencies-en-light.png) | — |
| 02.03 批量操作 | <a href="02-master/03-batch-zh-light.png"><img width="280" src="02-master/03-batch-zh-light.png" alt="批量操作中文浅色"></a><br>[中文深色](02-master/03-batch-zh-dark.png) · [英文浅色](02-master/03-batch-en-light.png) | — |
| 02.04 外部主会话 | <a href="02-master/04-external-zh-light.png"><img width="280" src="02-master/04-external-zh-light.png" alt="外部主会话中文浅色"></a><br>[中文深色](02-master/04-external-zh-dark.png) · [英文浅色](02-master/04-external-en-light.png) | — |

### [03 子会话](03-session/README.md)

| 页面 | 标准窗 | 小窗 |
| --- | --- | --- |
| 03.01 对话与差异 | <a href="03-session/01-conversation-zh-light.png"><img width="280" src="03-session/01-conversation-zh-light.png" alt="对话与差异中文浅色"></a><br>[中文深色](03-session/01-conversation-zh-dark.png) · [英文浅色](03-session/01-conversation-en-light.png) | <a href="03-session/01-conversation-zh-light-small.png"><img width="218" src="03-session/01-conversation-zh-light-small.png" alt="对话与差异小窗中文浅色"></a><br>[中文深色](03-session/01-conversation-zh-dark-small.png) · [英文浅色](03-session/01-conversation-en-light-small.png) |
| 03.02 原生子代理 | <a href="03-session/02-agents-zh-light.png"><img width="280" src="03-session/02-agents-zh-light.png" alt="原生子代理中文浅色"></a><br>[中文深色](03-session/02-agents-zh-dark.png) · [英文浅色](03-session/02-agents-en-light.png) | <a href="03-session/02-agents-zh-light-small.png"><img width="218" src="03-session/02-agents-zh-light-small.png" alt="原生子代理小窗中文浅色"></a><br>[中文深色](03-session/02-agents-zh-dark-small.png) · [英文浅色](03-session/02-agents-en-light-small.png) |
| 03.03 同组切换 | <a href="03-session/03-switcher-zh-light.png"><img width="280" src="03-session/03-switcher-zh-light.png" alt="同组切换中文浅色"></a><br>[中文深色](03-session/03-switcher-zh-dark.png) · [英文浅色](03-session/03-switcher-en-light.png) | <a href="03-session/03-switcher-zh-light-small.png"><img width="218" src="03-session/03-switcher-zh-light-small.png" alt="同组切换小窗中文浅色"></a><br>[中文深色](03-session/03-switcher-zh-dark-small.png) · [英文浅色](03-session/03-switcher-en-light-small.png) |
| 03.04 结果回传 | <a href="03-session/04-handoff-zh-light.png"><img width="280" src="03-session/04-handoff-zh-light.png" alt="结果回传中文浅色"></a><br>[中文深色](03-session/04-handoff-zh-dark.png) · [英文浅色](03-session/04-handoff-en-light.png) | <a href="03-session/04-handoff-zh-light-small.png"><img width="218" src="03-session/04-handoff-zh-light-small.png" alt="结果回传小窗中文浅色"></a><br>[中文深色](03-session/04-handoff-zh-dark-small.png) · [英文浅色](03-session/04-handoff-en-light-small.png) |

### [04 首页](04-home/README.md)

| 页面 | 标准窗 | 小窗 |
| --- | --- | --- |
| 04.01 会话总览 | <a href="04-home/01-overview-zh-light.png"><img width="280" src="04-home/01-overview-zh-light.png" alt="会话总览中文浅色"></a><br>[中文深色](04-home/01-overview-zh-dark.png) · [英文浅色](04-home/01-overview-en-light.png) | <a href="04-home/01-overview-zh-light-small.png"><img width="218" src="04-home/01-overview-zh-light-small.png" alt="会话总览小窗中文浅色"></a><br>[中文深色](04-home/01-overview-zh-dark-small.png) · [英文浅色](04-home/01-overview-en-light-small.png) |
| 04.02 全局实时 | <a href="04-home/02-live-zh-light.png"><img width="280" src="04-home/02-live-zh-light.png" alt="全局实时中文浅色"></a><br>[中文深色](04-home/02-live-zh-dark.png) · [英文浅色](04-home/02-live-en-light.png) | <a href="04-home/02-live-zh-light-small.png"><img width="218" src="04-home/02-live-zh-light-small.png" alt="全局实时小窗中文浅色"></a><br>[中文深色](04-home/02-live-zh-dark-small.png) · [英文浅色](04-home/02-live-en-light-small.png) |
| 04.03 离开期间 | <a href="04-home/03-away-zh-light.png"><img width="280" src="04-home/03-away-zh-light.png" alt="离开期间中文浅色"></a><br>[中文深色](04-home/03-away-zh-dark.png) · [英文浅色](04-home/03-away-en-light.png) | — |
| 04.04 需要你 | <a href="04-home/04-inbox-zh-light.png"><img width="280" src="04-home/04-inbox-zh-light.png" alt="需要你中文浅色"></a><br>[中文深色](04-home/04-inbox-zh-dark.png) · [英文浅色](04-home/04-inbox-en-light.png) | — |

### [05 新建与派发](05-dispatch/README.md)

| 页面 | 标准窗 | 小窗 |
| --- | --- | --- |
| 05.01 单个派发 | <a href="05-dispatch/01-single-zh-light.png"><img width="280" src="05-dispatch/01-single-zh-light.png" alt="单个派发中文浅色"></a><br>[中文深色](05-dispatch/01-single-zh-dark.png) · [英文浅色](05-dispatch/01-single-en-light.png) | <a href="05-dispatch/01-single-zh-light-small.png"><img width="218" src="05-dispatch/01-single-zh-light-small.png" alt="单个派发小窗中文浅色"></a><br>[中文深色](05-dispatch/01-single-zh-dark-small.png) · [英文浅色](05-dispatch/01-single-en-light-small.png) |
| 05.02 主会话与 Run | <a href="05-dispatch/02-destination-zh-light.png"><img width="280" src="05-dispatch/02-destination-zh-light.png" alt="主会话与 Run中文浅色"></a><br>[中文深色](05-dispatch/02-destination-zh-dark.png) · [英文浅色](05-dispatch/02-destination-en-light.png) | <a href="05-dispatch/02-destination-zh-light-small.png"><img width="218" src="05-dispatch/02-destination-zh-light-small.png" alt="主会话与 Run小窗中文浅色"></a><br>[中文深色](05-dispatch/02-destination-zh-dark-small.png) · [英文浅色](05-dispatch/02-destination-en-light-small.png) |
| 05.03 批量派发 | <a href="05-dispatch/03-batch-zh-light.png"><img width="280" src="05-dispatch/03-batch-zh-light.png" alt="批量派发中文浅色"></a><br>[中文深色](05-dispatch/03-batch-zh-dark.png) · [英文浅色](05-dispatch/03-batch-en-light.png) | <a href="05-dispatch/03-batch-zh-light-small.png"><img width="218" src="05-dispatch/03-batch-zh-light-small.png" alt="批量派发小窗中文浅色"></a><br>[中文深色](05-dispatch/03-batch-zh-dark-small.png) · [英文浅色](05-dispatch/03-batch-en-light-small.png) |
| 05.04 命令面板 | <a href="05-dispatch/04-commands-zh-light.png"><img width="280" src="05-dispatch/04-commands-zh-light.png" alt="命令面板中文浅色"></a><br>[中文深色](05-dispatch/04-commands-zh-dark.png) · [英文浅色](05-dispatch/04-commands-en-light.png) | <a href="05-dispatch/04-commands-zh-light-small.png"><img width="218" src="05-dispatch/04-commands-zh-light-small.png" alt="命令面板小窗中文浅色"></a><br>[中文深色](05-dispatch/04-commands-zh-dark-small.png) · [英文浅色](05-dispatch/04-commands-en-light-small.png) |
| 05.05 全局搜索 | <a href="05-dispatch/05-search-zh-light.png"><img width="280" src="05-dispatch/05-search-zh-light.png" alt="全局搜索中文浅色"></a><br>[中文深色](05-dispatch/05-search-zh-dark.png) · [英文浅色](05-dispatch/05-search-en-light.png) | <a href="05-dispatch/05-search-zh-light-small.png"><img width="218" src="05-dispatch/05-search-zh-light-small.png" alt="全局搜索小窗中文浅色"></a><br>[中文深色](05-dispatch/05-search-zh-dark-small.png) · [英文浅色](05-dispatch/05-search-en-light-small.png) |

### [06 审批与审阅](06-decisions/README.md)

| 页面 | 标准窗 | 小窗 |
| --- | --- | --- |
| 06.01 命令审批 | <a href="06-decisions/01-command-zh-light.png"><img width="280" src="06-decisions/01-command-zh-light.png" alt="命令审批中文浅色"></a><br>[中文深色](06-decisions/01-command-zh-dark.png) · [英文浅色](06-decisions/01-command-en-light.png) | — |
| 06.02 文件审批 | <a href="06-decisions/02-file-zh-light.png"><img width="280" src="06-decisions/02-file-zh-light.png" alt="文件审批中文浅色"></a><br>[中文深色](06-decisions/02-file-zh-dark.png) · [英文浅色](06-decisions/02-file-en-light.png) | <a href="06-decisions/02-file-zh-light-small.png"><img width="218" src="06-decisions/02-file-zh-light-small.png" alt="文件审批小窗中文浅色"></a><br>[中文深色](06-decisions/02-file-zh-dark-small.png) · [英文浅色](06-decisions/02-file-en-light-small.png) |
| 06.03 网络审批 | <a href="06-decisions/03-network-zh-light.png"><img width="280" src="06-decisions/03-network-zh-light.png" alt="网络审批中文浅色"></a><br>[中文深色](06-decisions/03-network-zh-dark.png) · [英文浅色](06-decisions/03-network-en-light.png) | — |
| 06.04 表单提问 | <a href="06-decisions/04-form-zh-light.png"><img width="280" src="06-decisions/04-form-zh-light.png" alt="表单提问中文浅色"></a><br>[中文深色](06-decisions/04-form-zh-dark.png) · [英文浅色](06-decisions/04-form-en-light.png) | <a href="06-decisions/04-form-zh-light-small.png"><img width="218" src="06-decisions/04-form-zh-light-small.png" alt="表单提问小窗中文浅色"></a><br>[中文深色](06-decisions/04-form-zh-dark-small.png) · [英文浅色](06-decisions/04-form-en-light-small.png) |
| 06.05 合并预览 | <a href="06-decisions/05-merge-zh-light.png"><img width="280" src="06-decisions/05-merge-zh-light.png" alt="合并预览中文浅色"></a><br>[中文深色](06-decisions/05-merge-zh-dark.png) · [英文浅色](06-decisions/05-merge-en-light.png) | — |
| 06.06 差异审阅 | <a href="06-decisions/06-diff-zh-light.png"><img width="280" src="06-decisions/06-diff-zh-light.png" alt="差异审阅中文浅色"></a><br>[中文深色](06-decisions/06-diff-zh-dark.png) · [英文浅色](06-decisions/06-diff-en-light.png) | <a href="06-decisions/06-diff-zh-light-small.png"><img width="218" src="06-decisions/06-diff-zh-light-small.png" alt="差异审阅小窗中文浅色"></a><br>[中文深色](06-decisions/06-diff-zh-dark-small.png) · [英文浅色](06-decisions/06-diff-en-light-small.png) |
| 06.07 轮次菜单 | <a href="06-decisions/07-turn-zh-light.png"><img width="280" src="06-decisions/07-turn-zh-light.png" alt="轮次菜单中文浅色"></a><br>[中文深色](06-decisions/07-turn-zh-dark.png) · [英文浅色](06-decisions/07-turn-en-light.png) | — |
| 06.08 合并冲突 | <a href="06-decisions/08-conflict-zh-light.png"><img width="280" src="06-decisions/08-conflict-zh-light.png" alt="合并冲突中文浅色"></a><br>[中文深色](06-decisions/08-conflict-zh-dark.png) · [英文浅色](06-decisions/08-conflict-en-light.png) | <a href="06-decisions/08-conflict-zh-light-small.png"><img width="218" src="06-decisions/08-conflict-zh-light-small.png" alt="合并冲突小窗中文浅色"></a><br>[中文深色](06-decisions/08-conflict-zh-dark-small.png) · [英文浅色](06-decisions/08-conflict-en-light-small.png) |

### [07 设置与引导](07-settings/README.md)

| 页面 | 标准窗 | 小窗 |
| --- | --- | --- |
| 07.01 执行端 | <a href="07-settings/01-providers-zh-light.png"><img width="280" src="07-settings/01-providers-zh-light.png" alt="执行端中文浅色"></a><br>[中文深色](07-settings/01-providers-zh-dark.png) · [英文浅色](07-settings/01-providers-en-light.png) | — |
| 07.02 模型配置 | <a href="07-settings/02-models-zh-light.png"><img width="280" src="07-settings/02-models-zh-light.png" alt="模型配置中文浅色"></a><br>[中文深色](07-settings/02-models-zh-dark.png) · [英文浅色](07-settings/02-models-en-light.png) | <a href="07-settings/02-models-zh-light-small.png"><img width="218" src="07-settings/02-models-zh-light-small.png" alt="模型配置小窗中文浅色"></a><br>[中文深色](07-settings/02-models-zh-dark-small.png) · [英文浅色](07-settings/02-models-en-light-small.png) |
| 07.03 手机与中继 | <a href="07-settings/03-phone-zh-light.png"><img width="280" src="07-settings/03-phone-zh-light.png" alt="手机与中继中文浅色"></a><br>[中文深色](07-settings/03-phone-zh-dark.png) · [英文浅色](07-settings/03-phone-en-light.png) | <a href="07-settings/03-phone-zh-light-small.png"><img width="218" src="07-settings/03-phone-zh-light-small.png" alt="手机与中继小窗中文浅色"></a><br>[中文深色](07-settings/03-phone-zh-dark-small.png) · [英文浅色](07-settings/03-phone-en-light-small.png) |
| 07.04 电源与休眠 | <a href="07-settings/04-power-zh-light.png"><img width="280" src="07-settings/04-power-zh-light.png" alt="电源与休眠中文浅色"></a><br>[中文深色](07-settings/04-power-zh-dark.png) · [英文浅色](07-settings/04-power-en-light.png) | — |
| 07.05 存储 | <a href="07-settings/05-storage-zh-light.png"><img width="280" src="07-settings/05-storage-zh-light.png" alt="存储中文浅色"></a><br>[中文深色](07-settings/05-storage-zh-dark.png) · [英文浅色](07-settings/05-storage-en-light.png) | — |
| 07.06 原生历史 | <a href="07-settings/06-history-zh-light.png"><img width="280" src="07-settings/06-history-zh-light.png" alt="原生历史中文浅色"></a><br>[中文深色](07-settings/06-history-zh-dark.png) · [英文浅色](07-settings/06-history-en-light.png) | — |
| 07.07 通知 | <a href="07-settings/07-notifications-zh-light.png"><img width="280" src="07-settings/07-notifications-zh-light.png" alt="通知中文浅色"></a><br>[中文深色](07-settings/07-notifications-zh-dark.png) · [英文浅色](07-settings/07-notifications-en-light.png) | — |
| 07.08 更新 | <a href="07-settings/08-updates-zh-light.png"><img width="280" src="07-settings/08-updates-zh-light.png" alt="更新中文浅色"></a><br>[中文深色](07-settings/08-updates-zh-dark.png) · [英文浅色](07-settings/08-updates-en-light.png) | — |
| 07.09 诊断 | <a href="07-settings/09-diagnostics-zh-light.png"><img width="280" src="07-settings/09-diagnostics-zh-light.png" alt="诊断中文浅色"></a><br>[中文深色](07-settings/09-diagnostics-zh-dark.png) · [英文浅色](07-settings/09-diagnostics-en-light.png) | — |
| 07.10 首次引导 | <a href="07-settings/10-onboarding-zh-light.png"><img width="280" src="07-settings/10-onboarding-zh-light.png" alt="首次引导中文浅色"></a><br>[中文深色](07-settings/10-onboarding-zh-dark.png) · [英文浅色](07-settings/10-onboarding-en-light.png) | <a href="07-settings/10-onboarding-zh-light-small.png"><img width="218" src="07-settings/10-onboarding-zh-light-small.png" alt="首次引导小窗中文浅色"></a><br>[中文深色](07-settings/10-onboarding-zh-dark-small.png) · [英文浅色](07-settings/10-onboarding-en-light-small.png) |

### [08 状态与面板](08-states/README.md)

| 页面 | 标准窗 | 小窗 |
| --- | --- | --- |
| 08.01 会话空态 | <a href="08-states/01-empty-zh-light.png"><img width="280" src="08-states/01-empty-zh-light.png" alt="会话空态中文浅色"></a><br>[中文深色](08-states/01-empty-zh-dark.png) · [英文浅色](08-states/01-empty-en-light.png) | — |
| 08.02 记录加载 | <a href="08-states/02-loading-zh-light.png"><img width="280" src="08-states/02-loading-zh-light.png" alt="记录加载中文浅色"></a><br>[中文深色](08-states/02-loading-zh-dark.png) · [英文浅色](08-states/02-loading-en-light.png) | — |
| 08.03 执行失败 | <a href="08-states/03-error-zh-light.png"><img width="280" src="08-states/03-error-zh-light.png" alt="执行失败中文浅色"></a><br>[中文深色](08-states/03-error-zh-dark.png) · [英文浅色](08-states/03-error-en-light.png) | — |
| 08.04 网络离线 | <a href="08-states/04-offline-zh-light.png"><img width="280" src="08-states/04-offline-zh-light.png" alt="网络离线中文浅色"></a><br>[中文深色](08-states/04-offline-zh-dark.png) · [英文浅色](08-states/04-offline-en-light.png) | — |
| 08.05 引擎断开 | <a href="08-states/05-disconnected-zh-light.png"><img width="280" src="08-states/05-disconnected-zh-light.png" alt="引擎断开中文浅色"></a><br>[中文深色](08-states/05-disconnected-zh-dark.png) · [英文浅色](08-states/05-disconnected-en-light.png) | <a href="08-states/05-disconnected-zh-light-small.png"><img width="218" src="08-states/05-disconnected-zh-light-small.png" alt="引擎断开小窗中文浅色"></a><br>[中文深色](08-states/05-disconnected-zh-dark-small.png) · [英文浅色](08-states/05-disconnected-en-light-small.png) |
| 08.06 窗口与回传 | <a href="08-states/06-window-zh-light.png"><img width="280" src="08-states/06-window-zh-light.png" alt="窗口与回传中文浅色"></a><br>[中文深色](08-states/06-window-zh-dark.png) · [英文浅色](08-states/06-window-en-light.png) | <a href="08-states/06-window-zh-light-small.png"><img width="218" src="08-states/06-window-zh-light-small.png" alt="窗口与回传小窗中文浅色"></a><br>[中文深色](08-states/06-window-zh-dark-small.png) · [英文浅色](08-states/06-window-en-light-small.png) |
| 08.07 托盘与通知 | <a href="08-states/07-desktop-zh-light.png"><img width="280" src="08-states/07-desktop-zh-light.png" alt="托盘与通知中文浅色"></a><br>[中文深色](08-states/07-desktop-zh-dark.png) · [英文浅色](08-states/07-desktop-en-light.png) | — |
| 08.08 终端面板 | <a href="08-states/08-terminal-zh-light.png"><img width="280" src="08-states/08-terminal-zh-light.png" alt="终端面板中文浅色"></a><br>[中文深色](08-states/08-terminal-zh-dark.png) · [英文浅色](08-states/08-terminal-en-light.png) | <a href="08-states/08-terminal-zh-light-small.png"><img width="218" src="08-states/08-terminal-zh-light-small.png" alt="终端面板小窗中文浅色"></a><br>[中文深色](08-states/08-terminal-zh-dark-small.png) · [英文浅色](08-states/08-terminal-en-light-small.png) |
| 08.09 文件面板 | <a href="08-states/09-files-zh-light.png"><img width="280" src="08-states/09-files-zh-light.png" alt="文件面板中文浅色"></a><br>[中文深色](08-states/09-files-zh-dark.png) · [英文浅色](08-states/09-files-en-light.png) | <a href="08-states/09-files-zh-light-small.png"><img width="218" src="08-states/09-files-zh-light-small.png" alt="文件面板小窗中文浅色"></a><br>[中文深色](08-states/09-files-zh-dark-small.png) · [英文浅色](08-states/09-files-en-light-small.png) |
