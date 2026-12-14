# Clef 桌面版 v2 · 新建任务与派发

标准窗为 1440 × 900 @2x（2880 × 1800），小窗为 860 × 580 @2x（1720 × 1160）。小窗沿用第 1 组的 248 px 左栏与 48 px 顶栏，收起右栏。

| 页面 | 中文浅色 | 中文深色 | 英文浅色 |
| --- | --- | --- | --- |
| 单个派发 | [勾选 Run 03 的两项依赖](01-single-zh-light.png) | [运行中和等待你的子会话汇入复核任务](01-single-zh-dark.png) | [核对模型、权限与隔离方式](01-single-en-light.png) |
| 单个派发 · 小窗 | [两项依赖收成可移除标签](01-single-zh-light-small.png) | [底部保留回传目标和派发操作](01-single-zh-dark-small.png) | [同一行放下执行端和三个设置标签](01-single-en-light-small.png) |
| 主会话与 Run | [内建和外部主会话并列，独立会话单列](02-destination-zh-light.png) | [焦点框与选中的 Run 对齐](02-destination-zh-dark.png) | [来源、完成数与新建 Run 入口](02-destination-en-light.png) |
| 主会话与 Run · 小窗 | [双列选择器保留当前归属](02-destination-zh-light-small.png) | [状态点与折叠树对应](02-destination-zh-dark-small.png) | [完整显示 Claude Code 来源与进度](02-destination-en-light-small.png) |
| 批量派发 | [新建 Run 04，三项任务共用主会话](03-batch-zh-light.png) | [编号串联并行任务和后续验证](03-batch-zh-dark.png) | [每行显示任务摘要、执行端和模型](03-batch-en-light.png) |
| 批量派发 · 小窗 | [编号区分各项依赖](03-batch-zh-light-small.png) | [选中行与下方任务编辑器对应](03-batch-zh-dark-small.png) | [保留三行任务和批量派发按钮](03-batch-en-light-small.png) |
| 命令面板 | [当前 Run 的派发操作排在全局命令前](04-commands-zh-light.png) | [浮层标明派发目标和键盘选中项](04-commands-zh-dark.png) | [区分会话内搜索与全局搜索](04-commands-en-light.png) |
| 命令面板 · 小窗 | [紧凑列表保留主会话路径](04-commands-zh-light-small.png) | [面板下方可见完全访问标签](04-commands-zh-dark-small.png) | [命令、会话名与快捷键并列](04-commands-en-light-small.png) |
| 全局搜索 | [按主会话和 Run 分组，独立会话另列](05-search-zh-light.png) | [突出匹配词，右侧预览派发原文](05-search-zh-dark.png) | [从预览定位到原来的子会话](05-search-en-light.png) |
| 全局搜索 · 小窗 | [收起预览，保留项目和分类筛选](05-search-zh-light-small.png) | [两组 Run 的结果与状态点](05-search-zh-dark-small.png) | [显示匹配摘要与键盘操作](05-search-en-light-small.png) |

「Atlas 发布准备」通过 Run 03 追加一个复核子会话，通过新建的 Run 04 批量派发三项任务。依赖只决定执行顺序，结果仍回传主会话。带锁的原生子代理只读，不列入派发或依赖选项。

输入框默认显示「完全访问」。批量页的执行端、模型、权限与隔离标签对应当前选中的子会话。沿用外壳的 ⌘K 全局搜索入口，⌘/ 打开命令面板。
