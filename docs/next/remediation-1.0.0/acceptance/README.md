# Clef 1.0.0 界面评审与验收记录

2026-12-13　·　阶段一　·　设计稿 01　·　**已获准实施**

[查看 1.0.0 构建 10000 的实测记录与剩余验收项](implementation.md)

[打开可交互界面稿](../design/index.html)　·　[完整方案和证据](../README.md)　·　[九项验收卡](#九项验收卡)

这次确认的是聊天入口、阅读方式、权限和模型菜单、应用标志及配对流程。基础版本为 `main 83c3afe`（2.1.1，Wire v7）。以下保留阶段一设计原型和当时的验收卡。产品验证结果在上方实测记录中单列。

## 推荐核对顺序

1. 选 **新聊天**，点右下角「图 9 目标」并排对照。选择「临时工作区」或项目，输入「分析这个项目」。消息就地进入对话，不显示派发表单。普通消息可以在当前会话独立处理。
2. 选 **会话**，对照图 3。点灰色「已读取 3 个文件 · 运行了 2 条命令」，再点 `git status`。选「待处理」查看在正文中保留的审批和提问。
3. 选 **权限**，对照图 7。先选「请求批准」，再切到「完全访问权限」试验提权确认。「只读」「计划」在输入框的「＋ → 附加限制」中。截图以完全访问演示选中态，产品保留用户已存偏好。
4. 选 **模型**，搜索 `6.1`，用方向键和回车选中。原「极高」变为「跟随默认」，重新展开强度只能看到该示例模型支持的选项。图 1 仅用于定位现状。模型名称、支持档位均为演示数据。
5. 选 **派发** 查看单个委派的回传结果，展开「派发详情」核对目录。点「试试派发两个子会话」，检查先列分工、依赖、独立额度和工作树。可以取消，确认派发也不会授权合并。
6. 选 **Logo** 对照旧版分叉与波形，再选 **扫码** 逐步模拟连接。通过「连接诊断」进入错误网络或过期场景。**网页配对** 展示未安装 App、六位码比对和重试。图中演示码不含有效邀请。

上方可切换主题、尺寸和原尺寸查看。图 1、3、7、9 可以和同尺寸同主题的方案截图并排查看。原参考图含私人会话和本机信息，供本地核对。重载页面会清空预览中的配置和对话。

## 16 个场景，64 张 PNG

| 场景 | 对应 | 观察重点 | 1440 × 900 | 1440 × 900 | 860 × 580 | 860 × 580 |
|---|---|---|---|---|---|---|
| 01 新聊天 | 图 9 · R08 | 空白入口与两层输入框 | [浅色](../design/screens/new-light-wide.png) | [深色](../design/screens/new-dark-wide.png) | [浅色](../design/screens/new-light-small.png) | [深色](../design/screens/new-dark-small.png) |
| 02 会话正文 | 图 3 · R05 | 先读正文，过程默认收起 | [浅色](../design/screens/chat-light-wide.png) | [深色](../design/screens/chat-dark-wide.png) | [浅色](../design/screens/chat-light-small.png) | [深色](../design/screens/chat-dark-small.png) |
| 03 展开工具 | 图 3 / 4 · R05 | 点摘要后再点具体命令 | [浅色](../design/screens/expanded-light-wide.png) | [深色](../design/screens/expanded-dark-wide.png) | [浅色](../design/screens/expanded-light-small.png) | [深色](../design/screens/expanded-dark-small.png) |
| 04 权限菜单 | 图 7 · R07 | 左下角向上展开三档 | [浅色](../design/screens/access-light-wide.png) | [深色](../design/screens/access-dark-wide.png) | [浅色](../design/screens/access-light-small.png) | [深色](../design/screens/access-dark-small.png) |
| 05 模型选择 | 图 1 · R02 | 搜索、勾选、自定义 | [浅色](../design/screens/model-light-wide.png) | [深色](../design/screens/model-dark-wide.png) | [浅色](../design/screens/model-light-small.png) | [深色](../design/screens/model-dark-small.png) |
| 06 思考强度 | 图 1 · R02 | 候选随模型变化 | [浅色](../design/screens/effort-light-wide.png) | [深色](../design/screens/effort-dark-wide.png) | [浅色](../design/screens/effort-light-small.png) | [深色](../design/screens/effort-dark-small.png) |
| 07 单个派发 | R08 | 用户明确委派后就地回传 | [浅色](../design/screens/dispatch-light-wide.png) | [深色](../design/screens/dispatch-dark-wide.png) | [浅色](../design/screens/dispatch-light-small.png) | [深色](../design/screens/dispatch-dark-small.png) |
| 08 工作树详情 | 图 5 · R06 | 父聊天留在 main，卡内显示子树 | [浅色](../design/screens/detail-light-wide.png) | [深色](../design/screens/detail-dark-wide.png) | [浅色](../design/screens/detail-light-small.png) | [深色](../design/screens/detail-dark-small.png) |
| 09 多个派发 | R08 | 分工、目录、额度，先等确认 | [浅色](../design/screens/batch-light-wide.png) | [深色](../design/screens/batch-dark-wide.png) | [浅色](../design/screens/batch-light-small.png) | [深色](../design/screens/batch-dark-small.png) |
| 10 待处理 | R05 / A08 | 审批、提问保留在正文 | [浅色](../design/screens/inbox-light-wide.png) | [深色](../design/screens/inbox-dark-wide.png) | [浅色](../design/screens/inbox-light-small.png) | [深色](../design/screens/inbox-dark-small.png) |
| 11 Logo 与版本 | R01 / R03 | 旧版分叉标志与现状对照 | [浅色](../design/screens/brand-light-wide.png) | [深色](../design/screens/brand-dark-wide.png) | [浅色](../design/screens/brand-light-small.png) | [深色](../design/screens/brand-dark-small.png) |
| 12 电脑端扫码 | R09 | 说明扫码入口与连接步骤 | [浅色](../design/screens/pair-light-wide.png) | [深色](../design/screens/pair-dark-wide.png) | [浅色](../design/screens/pair-light-small.png) | [深色](../design/screens/pair-dark-small.png) |
| 13 核对六位码 | R09 | 电脑端显示手机已确认 | [浅色](../design/screens/confirm-light-wide.png) | [深色](../design/screens/confirm-dark-wide.png) | [浅色](../design/screens/confirm-light-small.png) | [深色](../design/screens/confirm-dark-small.png) |
| 14 连接失败 | R09 | 检查入口、重试和取消 | [浅色](../design/screens/failed-light-wide.png) | [深色](../design/screens/failed-dark-wide.png) | [浅色](../design/screens/failed-light-small.png) | [深色](../design/screens/failed-dark-small.png) |
| 15 网页配对 | R09 | 未安装、核对、失败的手机端示意 | [浅色](../design/screens/mobile-light-wide.png) | [深色](../design/screens/mobile-dark-wide.png) | [浅色](../design/screens/mobile-light-small.png) | [深色](../design/screens/mobile-dark-small.png) |
| 16 配对成功 | R09 | 查看会话、聊天、回复 | [浅色](../design/screens/success-light-wide.png) | [深色](../design/screens/success-dark-wide.png) | [浅色](../design/screens/success-light-small.png) | [深色](../design/screens/success-dark-small.png) |

## 九项验收卡

每行的“产品待验”都表示尚无对应的发行构建和通过证据。实施时记录实际构建号、执行端、平台、操作录像或计时结果，再更新状态。正式验收使用产品构建，保留本次稿件作为基线。

| 需求与目标 | 操作及通过标准 | 失败条件 | 本轮证据 / 后续验证 |
|---|---|---|---|
| **R08** 需要时在聊天中说派发，[图 9](../figs/fig9-target-newchat.png) | 新聊天、续聊、临时工作区、独立会话、外部 CLI 分别复核。普通消息无子任务。明确委派后回到原对话，多项须先确认 | 强制填表、引用触发、重复创建、未经确认换端或拆分、串 Run | 01、07、09 待确认。产品待验，需真实请求、回传、重试和五条路径录像 |
| **R05** 阅读像[图 3](../figs/fig3-target-reading.png) | 长会话首开、切回、流式输出都先见正文。工具按段归并，点开明细后才读输出。审批、提问、待合并保留在流中 | 初始终端铺屏、失败原因不可找、审批被折叠 | 02、03、10 待确认。产品待验，补失败重试和合并场景 |
| **R07** [图 7](../figs/fig7-target-permission-panel.png) 三档审批 | 主、子、新聊天和设置共用面板。提权先确认，低风险代批只对有可靠回调的执行端开放。只读和计划另行保留 | 菜单形似但权限不一致，未知风险自动批准，越过父级限制 | 04 待确认。产品待验，对比配置、请求参数、执行端回调和结果 |
| **R02** [图 1](../figs/fig1-current-models.png) 模型和强度可下拉 | 整行点开、搜索、键盘选择、切换、保存重开。无效强度清除并提示。未知 ID 保留，目录失败可重试 | 只有装饰箭头，跨执行端串候选，显示值未生效 | 05、06 待确认。产品待验，以桌面、手机、MCP 的执行端回报为准 |
| **R01** 恢复原版应用标志 | 以 [1024 像素母版](../design/assets/clef-mac.png) 为准。比较 Dock、Finder、托盘、侧栏、通知、关于和手机，重启后复核 | 仍出现旧波形、图标缺失或错误缓存 | 11 待确认。原提交生成的 128 像素图与[候选](../figs/logo-old-candidate.png)逐字节一致。产品待验，需打包和安装 |
| **R09** 微信、浏览器扫码有反馈 | 微信、系统相机、浏览器、App 内扫码和粘贴分别测试。覆盖未安装、冷热启动、网络、过期、撤销。双端确认并保存成功才显示已连接，验证第一条消息 | 无反馈、误报、暴露邀请密钥、使用失效邀请、网页可越权审批 | 12–16 待确认。产品待验，需可信入口、真实握手及手机验证 |
| **R04** [图 2](../figs/fig2-current-loading.png) 点开会话卡顿 | 同机发行包首开、切回各 30 次，点击反馈 P95 ≤ 100 ms，首段正文 ≤ 500 ms，切回 ≤ 150 ms。历史未展开时输出读取为零 | 只测标题、仍全量解压、切换 20 次串页或丢消息 | 02 仅示意最终首屏。产品待验，需分段计时、字节数及调用记录 |
| **R06** [图 5](../figs/fig5-current-worktree-path.png) 项目内 Git 工作树 | 对照实际执行路径、`git worktree list`、分支与合并目标。新建树在仓库的 `.clef/worktrees/`。非 Git 目录明确提示，保留现有外置树 | 仅改路径文案、主仓库多出待提交文件、未经批准清理或迁移 | 08 为显示示意。产品待验，需真实临时 Git 副本和冲突、重试、清理记录 |
| **R03** 产品显示 1.0.0 | 新装、2.1.1 切换、历史系列、重复安装、中断恢复、回滚、升级 1.0.1。对照各端运行版本、签名、协议和数据 | 旧标签覆盖、安装被略过、激活失败误报成功、设置或会话丢失 | 11 仅示意目标版本。产品待验，需安装和回滚记录 |

## 验证范围与复核方法

- **已验证界面原型**。16 个场景各 4 种组合均已生成。Chrome 渲染检查覆盖窗口边界、主要容器横向溢出、菜单裁切、权限按钮遮挡和长会话回到底部按钮。小窗口的设置页和长对话允许纵向滚动。
- **已检查交互**。项目内 HTML 与离线单文件分别在宽屏浅色、窄屏深色各跑一轮，每份通过 106 个断言。没有脚本错误、资源失败或 HTTP 请求。只对示例路径做了检查，不能据此判断所有自然语言表达的真实派发行为。
- **尚待确认**。设计稿的视觉和交互取舍需用户确认。选择的旧版标志、自有中继优先和受信局域网后备、基础网页版范围列于[方案第 8 节](../README.md#8-采用的推荐方向)。
- **尚未执行**。本页没有连接引擎、调用模型、授权文件访问、开启听写、实际派发、迁移工作树、重置版本或真机配对。时间、模型、权限、消息、网络和手机状态均为本地示例。未启动部署或发布。
- **后续覆盖**。详见方案第 3 至 5 节的 A01–A08、遗留 01–11、N01–N14 和补充规则。按第 7 节逐项复核，先修过期的端到端测试并验证关联关系、权限回调和协议，再推进产品实现。

从仓库根运行下列命令可复核设计稿。需要当前 desktop 的 Playwright Core 依赖与本机 Chrome。第二条默认只校验，显式加 `--write` 才重生成 PNG。

```sh
node docs/next/remediation-1.0.0/design/review/check.cjs
node docs/next/remediation-1.0.0/design/review/capture.cjs
```

