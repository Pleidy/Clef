# Clef 桌面版 v2 · 统一设置与首次引导

标准窗 1440 × 900 @2x（2880 × 1800），小窗 860 × 580 @2x（1720 × 1160）。共 39 张 PNG。

| 页面 | 中文浅色 | 中文深色 | 英文浅色 |
| --- | --- | --- | --- |
| 执行端 | [本机工具、版本与启用状态](01-providers-zh-light.png) | [选中 codex 查看路径与认证](01-providers-zh-dark.png) | [模型名、检测与更新操作](01-providers-en-light.png) |
| 模型配置 | [配置别名、权限与输入框预览](02-models-zh-light.png) | [焦点环和默认配置的选中态](02-models-zh-dark.png) | [权限与思考强度的英文标签](02-models-en-light.png) |
| 手机与中继 | [局域网配对、设备权限和中继地址](03-phone-zh-light.png) | [区分电脑连接与手机验证](03-phone-zh-dark.png) | [链接时效及两种设备操作](03-phone-en-light.png) |
| 电源与休眠 | [供电状态与运行任务对应](04-power-zh-light.png) | [电脑和执行端分别设置休眠](04-power-zh-dark.png) | [明确接电条件与 30 分钟时限](04-power-en-light.png) |
| 存储 | [总占用、分类与可回收量](05-storage-zh-light.png) | [分段占比与缓存清理范围](05-storage-zh-dark.png) | [分类名称和数值按列对齐](05-storage-en-light.png) |
| 原生历史 | [来源目录、接管指令和消息预览](06-history-zh-light.png) | [区分展开会话与占用状态](06-history-zh-dark.png) | [额外目录接管时保留原记录](06-history-en-light.png) |
| 通知 | [项目静音与待办入口](07-notifications-zh-light.png) | [审批与合并通知保留来源路径](07-notifications-zh-dark.png) | [按通知类型进入对应操作](07-notifications-en-light.png) |
| 更新 | [当前版本、检查时间与本地更新包](08-updates-zh-light.png) | [引擎状态和旧宿主收尾信息](08-updates-zh-dark.png) | [区分检查更新与安装本地包](08-updates-en-light.png) |
| 诊断 | [引擎状态和需核对的会话](09-diagnostics-zh-light.png) | [故障来源、轮次与续接状态](09-diagnostics-zh-dark.png) | [诊断包内容及排除项](09-diagnostics-en-light.png) |
| 首次引导 | [选项目、检测工具与可选 MCP 注册](10-onboarding-zh-light.png) | [示例树说明跨 Run 复用与结果回传](10-onboarding-zh-dark.png) | [解释主会话派发和原生子代理只读](10-onboarding-en-light.png) |
| 模型配置小窗 | [保留权限选择和输入框预览](02-models-zh-light-small.png) | [收起配置列表与右栏](02-models-zh-dark-small.png) | [完整展示 Full access 和 Worktree](02-models-en-light-small.png) |
| 手机配对小窗 | [两端核对六位数字](03-phone-zh-light-small.png) | [确认配对与设备权限分区](03-phone-zh-dark-small.png) | [保留核对码与完整确认操作](03-phone-en-light-small.png) |
| 首次引导小窗 | [保留项目与进入工作区按钮](10-onboarding-zh-light-small.png) | [聚焦可用执行端和示例路径](10-onboarding-zh-dark-small.png) | [派发参数换行展示](10-onboarding-en-light-small.png) |

- 标准窗沿用 272 px 会话树、56 px 顶栏和 304 px 右栏。中间内容宽 720 px，右栏上方切换设置，下方保留当前 Run 的进度。小窗左栏 248 px、顶栏 48 px，设置目录收进顶栏。
- 引导将「Atlas 发布准备」标为示例。主会话按 Run 派发和复用子会话，锁图标表示子会话内的只读原生子代理。子会话结果回传主会话。
- 模型配置、输入框与引导预览均默认显示「完全访问」。手机设备的「完全控制 / 只读」单独展示。
