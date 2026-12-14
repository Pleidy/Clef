'use strict'
// Local design prototype. No requests, microphone access, credentials or persistent writes.
const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => Array.from(document.querySelectorAll(sel))
const esc = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const I = (name, size = 17) =>
  `<svg class="ico" aria-hidden="true" width="${size}" height="${size}" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round">${glyphs[name] || glyphs.Circle}</svg>`
const logo = '../figs/logo-old-candidate.png',
  old = '../figs/logo-current.png',
  macLogo = 'assets/clef-mac.png'
const btn = (act, txt, cls = '', hint = '') =>
  `<button type="button" data-act="${act}" class="${cls}" ${hint ? `aria-label="${esc(hint)}" title="${esc(hint)}"` : ''}>${txt}</button>`
const ib = (act, ico, label, size = 18, cl = '') => btn(act, I(ico, size), 'ib ' + cl, label)
const action = (act, label, style = '') => btn(act, label, 'action ' + style)
const fill = '<span class="sp"></span>'
const dot = '<span class="unread"></span>'
const arrow = I('ChevronDown', 14)
const lights = '<div class="lights" aria-hidden="true"><i></i><i></i><i></i></div>'
const scenes = [
  ['new', '新聊天', 9, '发送普通消息，或输入“派发 Claude 子会话检查测试”体验委派。'],
  ['chat', '会话', 3, '点击灰色工具摘要查看步骤，再展开命令输出。'],
  ['access', '权限', 7, '切换三档审批策略，试试从普通权限升到完全访问。'],
  ['model', '模型', 1, '搜索、切换模型，检查思考强度如何跟随模型变化。'],
  ['effort', '强度', 1, '切换强度后保存，返回新聊天查看生效的配置。'],
  ['dispatch', '派发', 0, '对比单个委派和多会话确认。所有内容均为演示数据。'],
  ['inbox', '待处理', 0, '审批和提问留在消息流中，未读标记不会遮住它们。'],
  ['brand', 'Logo', 0, '核对原版分叉标志在应用包、侧栏、托盘和通知中的效果。'],
  ['pair', '扫码', 0, '演示码不含邀请信息。可模拟网页打开、错误网络和六位码核对。'],
  ['mobile', '网页配对', 0, '手机浏览器的三个阶段。点击按钮可演示未安装、连接失败与重试。'],
]
const refs = {
  1: 'fig1-current-models.png',
  3: 'fig3-target-reading.png',
  7: 'fig7-target-permission-panel.png',
  9: 'fig9-target-newchat.png',
}
const params = new URLSearchParams(location.search)
const plain = params.has('plain'),
  app = $('#window')
document.body.classList.toggle('plain', plain)
const names = ['低', '中', '高', '极高', '最高']
const catalog = [
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', choices: [0, 1, 2, 3, 4] },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', choices: [1, 2, 3, 4] },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', choices: [1, 2, 3] },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', choices: [0, 1, 2] },
  { id: 'default', name: '跟随默认', choices: [] },
]
const permissionNames = ['请求批准', '帮我批准', '完全访问']
const profiles = [
  { alias: '默认', id: 'default', model: 0, effort: 3, access: 2, fast: false, rules: false },
  { alias: '编排', id: 'orchestrate', model: 1, effort: 4, access: 1, fast: true, rules: false },
  { alias: '代码审查', id: 'review', model: 2, effort: 2, access: 0, fast: false, rules: true },
]
let scene = 'new',
  dark = params.get('theme') === 'dark',
  small = params.get('size') === 'small',
  collapsed = false,
  zoom = false
let selected = 0,
  edit = { ...profiles[0] },
  current = { ...profiles[0] },
  project = 'Clef',
  scope = '中继',
  permLimit = '无',
  added = [],
  activePage = 'chat'
let menu = '',
  anchor = '',
  modal = '',
  expanded = new Set(),
  draft = '',
  conversation = [],
  pairStep = 'wait',
  mobileStep = 'start',
  drawer = false
let toastTimer,
  navHistory = [],
  navFuture = [],
  stageW,
  stageH,
  scale = 1,
  custom = '',
  approval
function review() {
  const [, name, ref, tip] = scenes.find((s) => s[0] === scene)
  $('#review').innerHTML =
    `<div class="id"><img src="${logo}" alt="">Clef <small>1.0.0</small></div><div class="divider"></div>
 <div class="pages">${scenes.map(([id, label], i) => btn('go:' + id, label, scene === id ? 'active' : '', `${i + 1} · ${label}`)).join('')}</div>${fill}
 <div class="tools">${btn('size', I('Monitor') + (small ? '860 × 580' : '1440 × 900'), '', '切换窗口尺寸')}${btn('theme', I(dark ? 'Sun' : 'Moon') + `<span class="theme-label">${dark ? '浅色' : '深色'}</span>`, '', '切换明暗主题')}${btn('zoom', I(zoom ? 'Minimize' : 'Maximize'), '', '适应窗口或原尺寸')}</div>`
  $('#guide').innerHTML =
    `<span class="note">界面稿 · 模拟数据 · ${name}</span><span class="explain cut">${tip}</span>${fill}${ref ? btn('reference', `图 ${ref} ${[3, 7, 9].includes(ref) ? '目标' : '原状'} ${I('ArrowUpRight', 14)}`, 'reference') : ''}${ib('prev', 'ChevronLeft', '上一张', 16)} ${scenes.findIndex((t) => t[0] === scene) + 1} / ${scenes.length} ${ib('next', 'ChevronRight', '下一张', 16)}`
  document.body.classList.toggle('midnight', dark)
}
function fit() {
  const stage = $('#stage'),
    b = $('#bounds'),
    cs = getComputedStyle(stage)
  stageW = small ? 860 : 1440
  stageH = small ? 580 : 900
  scale =
    plain || zoom
      ? 1
      : Math.min(
          1,
          (stage.clientWidth - 2 * parseFloat(cs.paddingLeft)) / stageW,
          (stage.clientHeight - 2 * parseFloat(cs.paddingTop)) / stageH,
        )
  Object.assign(b.style, { width: stageW * scale + 'px', height: stageH * scale + 'px' })
  Object.assign(app.style, { width: stageW + 'px', height: stageH + 'px', transform: `scale(${scale})` })
  if (menu) placeMenu()
}
function go(where, track = true) {
  if (!scenes.some((s) => s[0] === where)) return
  if (track && where !== scene) {
    navHistory.push(scene)
    navFuture = []
  }
  if (scene !== where) {
    if ($('.messages')) $('.messages').scrollTop = 0
    if ($('.prefs')) $('.prefs').scrollTop = 0
  }
  scene = where
  drawer = false
  expanded.clear()
  menu = modal = ''
  added = []
  approval = null
  draft = ''
  conversation = []
  collapsed = false
  custom = ''
  if (scene === 'model' || scene === 'effort') {
    selected = 0
    edit = { ...profiles[0] }
    menu = scene === 'model' ? 'models' : 'efforts'
    anchor = scene === 'model' ? 'profile-model' : 'profile-effort'
  }
  if (scene === 'access') {
    menu = 'access'
    anchor = 'access'
  }
  if (scene === 'pair') pairStep = 'wait'
  if (scene === 'mobile') mobileStep = 'start'
  if (scene === 'dispatch') activePage = 'single'
  if (scene === 'chat') activePage = 'chat'
  if (scene === 'inbox') {
    activePage = 'inbox'
    pendingStatus = 'waiting'
  }
  if (!plain) location.hash = where
  render()
  $('#stage').scrollTop = $('#stage').scrollLeft = 0
}
function macbar() {
  return `<div class="mac">${lights}${fill}${ib('collapse', 'PanelLeft', '收起侧栏', 17)}${ib('back', 'ChevronLeft', '后退', 18)}${ib('forward', 'ChevronRight', '前进', 18)}</div>`
}
const settingsPage = () => ['model', 'effort', 'brand', 'pair'].includes(scene)
function rail() {
  if (settingsPage())
    return `<aside class="side">${macbar()}<div class="setsnav railnav">${btn('go:new', I('ArrowLeft', 17) + '返回聊天')}<h2>设置</h2>
 ${btn('go:model', I('Box', 17) + '模型配置', ['model', 'effort'].includes(scene) ? 'sel' : '')}
 ${btn('go:access', I('ShieldCheck', 17) + '会话权限')}${btn('go:pair', I('Smartphone', 17) + '手机与中继', scene === 'pair' ? 'sel' : '')}
 ${btn('go:brand', I('Info', 17) + '关于 Clef', scene === 'brand' ? 'sel' : '')}</div>${fill}<div class="foot"><img src="${logo}" alt="" width="22">Clef ${fill}<span class="muted">1.0.0</span></div></aside>`
  const item = (title, id = '', kind = '', meta = '') =>
    btn(id || 'sample:' + title, `<span class="cut">${title}</span>${meta}`, 'railitem ' + kind)
  const conv = ['chat', 'dispatch', 'inbox'].includes(scene)
  return `<aside class="side">${macbar()}<div class="brandbar"><img src="${logo}" alt=""><span class="word">Clef</span>${fill}${ib('sort', 'ListFilter', '筛选会话', 17)}${ib('search', 'Search', '搜索聊天', 17)}</div>
 <div class="railnav">
 ${btn('go:new', I('SquarePen', 18) + '新聊天' + fill + '<kbd>⌘ N</kbd>', !conv ? 'sel' : '')}
 ${btn('search', I('Search', 18) + '搜索' + fill + '<kbd>⌘ K</kbd>')}
 ${btn('overview', I('LayoutGrid', 18) + '会话总览')}
 ${btn('inbox', I('Inbox', 18) + '需要你' + fill + '<span class="tag">1</span>')}</div>
 <div class="side-list">
 <div class="railhead">置顶${fill}${I('Pin', 13)}</div>
 ${item('桌面端交互规范')}${item('发布前检查清单')}
 <div class="railhead">${I('Folder', 15)}Clef${fill}${ib('go:new', 'SquarePen', '在 Clef 中新建聊天', 15)}</div>
 ${item('重构遗留问题排查', 'go:chat', scene === 'chat' ? 'sel' : '')}
 ${item('检查测试覆盖范围', 'go:dispatch', scene === 'dispatch' ? 'sel' : '', scene === 'dispatch' ? '' : dot)}
 ${scene === 'dispatch' && activePage === 'single' ? btn('child', I('CornerDownLeft', 14) + 'Claude · 检查测试', 'railitem child') : ''}
 ${item('整理会话变更记录', 'inbox', scene === 'inbox' ? 'sel' : '', '<span class="tag">待确认</span>')}
 ${item('优化模型配置', 'go:model')}${item('手机连接与同步', 'go:pair')}${item('应用图标和启动页', 'go:brand')}
 <div class="railhead">${I('Folder', 15)}设计工作室${fill}${ib('new-project', 'SquarePen', '在设计工作室中新建聊天', 15)}</div>
 ${item('常用图标与间距')}${item('浅色与深色模式')}${item('梳理侧栏导航')}
 <div class="railhead">最近聊天</div>
 ${item('本周工作回顾')}${item('整理项目说明文档')}</div>
 <div class="foot"><i class="ind"></i>本机引擎已连接${fill}${ib('go:model', 'Settings', '设置', 18)}</div></aside>`
}
function header() {
  const isChat = ['chat', 'dispatch', 'inbox'].includes(scene)
  return `<div class="titlebar">${collapsed ? lights + ib('collapse', 'PanelLeft', '打开侧栏', 17) : ''}
 ${isChat ? btn('topic', `<span class="cut">${scene === 'inbox' ? '整理会话变更记录' : scene === 'chat' ? (activePage === 'custom' ? esc(conversation[0]?.prompt.slice(0, 35) || '新聊天') : '重构遗留问题排查') : '检查测试覆盖范围'}</span>${arrow}`, 'title') : settingsPage() ? `<span class="topic">设置</span>${I('ChevronRight', 14)}<span>${scene === 'pair' ? '手机与中继' : scene === 'brand' ? '关于 Clef' : '模型配置'}</span>` : ''}
 ${fill}${isChat ? ib('more', 'Ellipsis', '更多操作') : ''}${settingsPage() ? ib('go:new', 'X', '关闭设置') : ib('inspect', 'PanelRight', '会话详情', 17)}</div>`
}
function dock(isChat) {
  const m = catalog[current.model]
  const mode = current.access
  return `<div class="dock">
 ${isChat ? ib('bottom', 'ArrowDown', '回到底部', 18, 'scrollbtn') : ''}
 ${!isChat ? `<div class="workspace">${btn('machine', I('Monitor', 16) + '此计算机')}${btn('project', I('Folder', 16) + esc(project))}${ib('branch', 'Ellipsis', '工作区设置', 17)}</div>` : ''}
 <div class="composer">${added.length ? `<div class="chips">${added.map((t, i) => btn('remove:' + i, I('Paperclip', 13) + esc(t) + I('X', 13))).join('')}</div>` : ''}
 <textarea id="message" rows="2" aria-label="消息" placeholder="${isChat ? '追加指令，@ 引用文件或会话…' : '随心输入…'}">${esc(draft)}</textarea>
 <div class="toolsline">
 ${ib('add', 'Plus', '添加附件或引用', 21)}
 ${btn('access', permissionNames[mode], (mode === 2 ? 'risk ' : '') + (menu === 'access' ? 'chosen' : ''), '切换权限')}
 ${permLimit !== '无' ? btn('limits', I('Lock', 13) + permLimit) : ''}
 ${fill}<span class="ring" title="上下文约 21%"></span>
 ${btn('quick-model', `<span class="cut">${esc(m.name)}</span> <span>${current.effort === null ? '默认' : names[current.effort]}</span>`, menu === 'quick-model' ? 'model chosen' : 'model', '切换模型和思考强度')}
 ${ib('dictate', 'Mic', '语音输入', 18)}
 ${ib('send', draft.trim() || isChat ? 'ArrowUp' : 'AudioLines', draft.trim() || isChat ? '发送' : '语音输入', 19, 'send')}</div></div>
 ${isChat ? `<div class="context">${btn('project', I('Folder', 14) + esc(project))}<i class="vr"></i>${btn('branch', I('GitBranch', 14) + 'main')}${fill}上下文 21%</div>` : ''}
 </div>`
}
function newChat() {
  return `<div class="mainflow"><div class="hero"><img alt="Clef" src="${logo}"><h1>${project === '临时工作区' ? '有什么可以帮你？' : `你想让我们在 ${btn('project', esc(project))} 中构建什么？`}</h1></div>${dock(false)}</div>`
}
const steps = [
  [
    'BookOpen',
    '已读取 3 个文件',
    'README.md　·　会话说明',
    'sessions.ts　·　订阅与恢复',
    'turn-content.tsx　·　正文和工具输出',
  ],
  ['SquareTerminal', '运行了 2 条命令', 'git status --short --branch', 'pnpm test'],
  ['FileSearch', '已检查会话记录和工具输出', '174 条桌面输出事件', '152 个命令引用，22 条文本块事件'],
  ['SquareTerminal', '运行了会话加载回放', '首次打开　152 次读取', '切回会话　152 次读取'],
]
function summary(ids) {
  const key = ids.join('-'),
    show = expanded.has(key)
  return (
    btn(
      'expand:' + key,
      I(steps[ids[0]][0], 16) +
        ids.map((i) => steps[i][1]).join(' · ') +
        I(show ? 'ChevronDown' : 'ChevronRight', 13),
      'summary',
    ) +
    (show
      ? `<div class="thread">${ids
          .map((i) =>
            steps[i]
              .slice(2)
              .map(
                (s, k) =>
                  `<div>${btn('expand:log' + i + k, I(i === 1 ? 'Terminal' : 'FileText', 14) + esc(s) + I('ChevronDown', 13))}${expanded.has('log' + i + k) ? `<pre>${i === 1 ? (k === 0 ? '## main…origin/main' : '测试完成 · 336 项通过') : '已核对　' + esc(s)}</pre>` : ''}</div>`,
              )
              .join(''),
          )
          .join('')}</div>`
      : '')
  )
}
const user = (text) => `<div class="bubble">${esc(text)}</div>`
const tools = () =>
  `<div class="reply-tools">${ib('copy', 'Copy', '复制回答', 15)}${ib('reply-info', 'Info', '查看消息信息', 15)}${ib('more', 'Ellipsis', '更多操作', 16)}</div>`
function readChat() {
  return (
    user('分析排查当前的最新项目还存在哪些遗留问题。（之前做过一次版本重构）') +
    btn(
      'expand:duration',
      '用时 11 分钟 22 秒' + I(expanded.has('duration') ? 'ChevronUp' : 'ChevronDown', 14),
      'duration',
    ) +
    (expanded.has('duration')
      ? '<div class="thread">检查工作区　·　运行回归测试　·　核对会话加载</div>'
      : '') +
    `<p>我会先确认当前分支、工作区改动和上次重构的范围，再跑项目已有的检查，沿关键流程排查。最后把能复现的问题、影响和修复优先级分开列清楚。</p>
 ${summary([0, 1])}
 <p>当前本地版本是 Clef 2.1.1，使用 Wire v7。干净副本已通过构建和类型检查。336 个单元测试用例全部通过，桌面端四组端到端测试中有一组仍在使用旧界面的选择器。</p>
 ${summary([2])}
 <p>我重点检查了打开历史会话时的卡顿。这个会话有 152 个命令输出引用，即使用户没有展开任何命令，桌面也会先请求这些内容。</p>
 ${summary([3])}
 <p><strong>建议先显示正文和最近一轮回复。</strong> 工具活动保留一行摘要，点击后再加载详情。这样既不打断阅读，也方便回头核对原始输出。</p>
 <p>另外，手机上的合并预览只列出最后一轮改动，实际合并却包含整个分支。修复前应先核对完整的文件清单。</p>${tools()}`
  )
}
function delegate(mode = 'single', who = 'Claude') {
  const batch = mode === 'batch',
    pending = mode === 'pending'
  if (pending)
    return `<p>这两项可以独立处理。确认后我会按下面的分工派发，完成后再向你汇报。</p><div class="callout"><div class="row">${I('GitFork')}<b>派发 2 个子会话</b><span class="tag">待确认</span></div><div class="runline">界面调整　·　Codex　·　独立工作树</div><div class="runline">回归测试　·　Claude　·　独立工作树</div><div class="hint">两项互不依赖，各自使用独立额度。合并前需另行确认。</div>${btn('expand:plan', '查看目录与权限 ' + arrow, 'summary')}${expanded.has('plan') ? '<div class="thread">.clef/worktrees/界面-32de　·　请求批准<br>.clef/worktrees/测试-473a　·　请求批准</div>' : ''}<div class="row">${fill}${action('decline-plan', '取消')}${action('accept-plan', '确认派发', 'main')}</div></div>`
  return `<p>${batch ? '两个子会话已分别完成界面和回归检查，结果汇总如下。' : `已派发 ${esc(who)} 子会话，结果已回到当前对话。`}</p><div class="callout"><div class="row">${I('GitFork')}<b>${batch ? '界面调整与回归测试' : esc(who) + ' · 检查测试覆盖范围'}</b><span class="status">${I('CircleCheck', 15)} 已完成</span></div>
 <div class="hint">${batch ? '2 个子会话 · 独立工作树 · 尚未合并' : '请求批准 · 独立工作树 · 用时 1 分 42 秒'}</div>
 ${batch ? '<div class="runline">Codex　·　界面调整　　完成</div><div class="runline">Claude　·　回归测试　　完成</div>' : ''}
 <div class="row runline">${I('FileCheck2', 16)}<span>单元测试已通过，发现 1 组过期的界面断言</span>${fill}${btn(batch ? 'batch-result' : 'child', '查看结果 ' + I('ChevronRight', 14), 'muted')}</div>
 ${btn('expand:dispatch', '派发详情 ' + arrow, 'muted')}${expanded.has('dispatch') ? `<div class="thread">归属当前对话 · ${batch ? '2 个任务并行，独立额度' : '无前置依赖'}<br>工作树　${batch ? '.clef/worktrees/界面-32de<br>工作树　.clef/worktrees/测试-473a' : '.clef/worktrees/检查测试-a17c<br>分支　clef/检查测试-a17c'}</div>` : ''}</div>
 <p>总览页测试还在查找旧的状态标签。建议改为校验“待核对”的实际显示内容，同时保留对审批和未读状态的检查。</p>${tools()}`
}
function thread() {
  const content =
    scene === 'inbox'
      ? inboxContent()
      : activePage === 'declined'
        ? user('派发两个子会话，分别处理界面和回归测试。') + '<p>已取消，没有派发子会话。</p>'
        : scene === 'chat' && activePage === 'chat'
          ? readChat()
          : activePage === 'single'
            ? user('派发 Claude 子会话检查测试覆盖范围，完成后把结果告诉我。') +
              delegate() +
              btn('try-batch', I('GitFork', 14) + '试试派发两个子会话', 'summary')
            : activePage === 'pending'
              ? user('派发两个子会话，分别处理界面和回归测试。') + delegate('pending')
              : activePage === 'batch'
                ? user('派发两个子会话，分别处理界面和回归测试。') + delegate('batch')
                : ''
  return `<div class="mainflow conversation"><div class="messages"><div class="reading">${content}${conversation.map((v, i) => `<div data-order="${i}">${user(v.prompt)}${v.kind ? delegate(v.kind, v.who) : `<p>${esc(v.text)}</p>${tools()}`}</div>`).join('')}</div></div>${dock(true)}</div>`
}

function toggle(act, on, label) {
  return `<button class="switch ${on ? 'on' : ''}" role="switch" aria-label="${label}" aria-checked="${on}" data-act="${act}"><span></span></button>`
}
const field = (name, body) => `<div class="field"><span class="lbl">${name}</span>${body}</div>`
const fieldbtn = (act, text, ico = '') =>
  btn(
    act,
    (ico ? I(ico, 16) : '') + `<span class="cut">${esc(text)}</span>` + fill + arrow,
    'fieldbox ' + (menu && anchor === act ? 'on' : ''),
  )
function models() {
  const m = catalog[edit.model]
  return `<div class="row"><h1>模型配置</h1>${fill}${action('provider', I('SquareTerminal', 16) + 'Codex ' + arrow)}</div>
 <p class="description">桌面、手机和 MCP 可以通过别名使用同一份配置。</p>
 <div class="secthead"><h2>已保存的配置</h2>${fill}${action('refresh', I('RefreshCw', 14) + '刷新目录', 'sm')}${action('add-profile', I('Plus', 15) + '添加配置', 'sm')}</div>
 <div class="linebox">${profiles.map((p, i) => btn('choose-profile:' + i, `<span class="alias">${I('Box', 16)}<b>${esc(p.alias)}</b></span><span>${esc(catalog[p.model].name)}</span><span>${names[p.effort] || '跟随默认'}</span>${I('Pencil', 15)}`, 'profrow ' + (selected === i ? 'on' : ''))).join('')}</div>
 <div class="secthead"><h2>${selected === -1 ? '添加配置' : '编辑配置'}</h2>${selected === 0 ? '<span class="pill">默认</span>' : ''}${fill}${selected > 0 ? ib('delete-profile', 'Trash2', '删除配置', 16) : ''}</div>
 <div class="editbox"><div class="formgrid">
 ${field('配置 ID', `<div class="fieldbox locked">${I('LockKeyhole', 14)}${esc(edit.id || '保存时自动生成')}</div>`)}
 ${field('别名', `<input aria-label="别名" id="alias" maxlength="24" value="${esc(edit.alias)}" placeholder="输入一个易记的名称">`)}
 ${field('模型', fieldbtn('profile-model', m.name, 'Box'))}
 ${field('思考强度', fieldbtn('profile-effort', names[edit.effort] || '跟随默认'))}
 ${field('权限', fieldbtn('profile-access', permissionNames[edit.access], 'ShieldCheck'))}
 <div class="switchrow"><span>快速模式</span>${toggle('fast', edit.fast, '快速模式')}</div></div>
 <div class="rule">${I('ListChecks', 16)}行为约束 <span class="sub">${edit.rules ? '派发首轮生效' : '已关闭'}</span>${fill}${toggle('rules', edit.rules, '行为约束')}</div>
 ${edit.rules ? `<textarea class="ruletext" id="rules" aria-label="行为约束内容" placeholder="填写派发给子会话的要求">${esc(edit.ruleText || '仅检查指定范围，并列出复现步骤。')}</textarea>` : ''}
 <div class="edit-actions"><span class="explain">${edit.changed ? '已清除不兼容的强度，请重新选择。' : selected === 0 ? '未指定配置时使用默认配置。' : '用别名选择这份配置。'}</span>${fill}${action('cancel-profile', '取消')}${action('save-profile', '保存配置', 'main')}</div></div>`
}
function brand() {
  return `<div class="brandpage"><div class="apphead"><img src="${macLogo}" alt="深色分叉图标"><h1>Clef</h1><p class="description">版本 1.0.0</p></div>
 <div class="secthead"><h2>应用标志</h2></div><div class="compare"><div class="logocard"><img src="${old}" alt="紫色波形"><div><b>2.1.1 现状</b><p>紫色波形</p></div></div>
 <div class="logocard pick"><img src="${logo}" alt="分叉标志"><div><b>1.0.0 方案</b><p>恢复原版深色分叉标志</p></div><span class="check">${I('CircleCheck', 19)}</span></div></div>
 <div class="secthead"><h2>不同位置的显示效果</h2></div><div class="samples">
 <figure><div><img src="${logo}" width="24" alt=""><b style="font-size:19px">Clef</b></div><figcaption>侧栏</figcaption></figure>
 <figure><div><span class="tray row"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><path d="m3 5 8 7-8 7" stroke-width="2.6"/><path d="M10 12Q14 12 16 7L19 5M10 12H20M10 12Q14 12 16 17L19 19" stroke-width="1.65"/><circle cx="19" cy="5" r="1.4" fill="currentColor"/><circle cx="20" cy="12" r="1.4" fill="currentColor"/><circle cx="19" cy="19" r="1.4" fill="currentColor"/></svg>${I('Wifi', 15)}</span></div><figcaption>菜单栏</figcaption></figure>
 <figure><div><span class="notif"><img src="${logo}" width="30" alt=""><span><b>Clef</b><p>测试检查已完成</p></span></span></div><figcaption>通知</figcaption></figure>
 <figure><div><img class="appico" src="${logo}" alt=""></div><figcaption>手机桌面</figcaption></figure>
 <figure><div><img src="${macLogo}" width="64" alt=""></div><figcaption>Dock</figcaption></figure></div></div>`
}
function pairing() {
  const n = ['wait', 'opened', 'handshake', 'verify', 'success'].indexOf(pairStep)
  const failed = pairStep === 'failure',
    verify = pairStep === 'verify',
    done = pairStep === 'success',
    expired = pairStep === 'expired'
  const qr = n < 3 && !failed && !expired
  const headline = failed
    ? '无法连接电脑'
    : expired
      ? '配对邀请已过期'
      : ['等待手机扫码', '手机已打开配对页', '正在建立连接', '在两台设备上核对数字', 'iPhone 已连接'][n]
  const text = failed
    ? '8 秒内未收到握手。请检查手机能否访问当前入口，或切换网络入口后重试。'
    : expired
      ? '请重新生成二维码。原来的邀请已失效。'
      : [
          '用系统相机或微信扫码，在浏览器中连接。也可以打开手机上的 Clef，选择“扫描配对二维码”。',
          '请在手机上选择使用网页版，或打开已安装的 Clef App。',
          '请保持两台设备在线。连接建立后，核对手机和电脑上的六位数字。',
          '手机端已确认。请再核对电脑与手机上的六位数字。数字不一致时请取消配对。',
          '这台设备可以查看会话、聊天和回复。你可以随时在电脑上撤销访问。',
        ][n]
  const next = failed
    ? '重试连接'
    : expired
      ? '重新生成'
      : done
        ? '查看我的设备'
        : verify
          ? '数字一致，允许配对'
          : n === 0
            ? '模拟手机扫码'
            : n === 1
              ? '使用网页版'
              : '查看核对码'
  return `<h1>手机与中继</h1><p class="description">手机扫码后可以直接在浏览器中查看会话和回复消息。</p>
 <div class="pairbox"><div class="qrbox">${qr ? `<div class="qr">${demoQr}</div><small>演示码 · 不可配对 · 01:58</small>` : verify ? `<div class="digits">268 415</div><small>演示核对码</small>` : `<div class="symbol ${done ? '' : 'danger'}">${I(done ? 'CircleCheck' : expired ? 'Clock3' : 'WifiOff', 33)}</div>`}</div>
 <div class="pairguide"><h2 class="row">${headline}</h2><p>${text}</p>
 ${!done && !verify ? btn('network', I('Wifi', 16) + (scope === '本机' ? '局域网 · 此计算机' : '自有中继域名') + arrow, 'fieldbox network') : ''}
 <div class="actions">${action('pair-next', next, 'main')}${!done ? action(n === 0 ? 'pair-copy' : 'pair-reset', n === 0 ? '复制一次性链接' : '取消配对') : ''}</div></div></div>
 <div class="steps">${['等待扫码', '已打开', '握手中', '核对六位码', '已连接'].map((s, i) => (i ? '<i></i>' : '') + `<span class="row ${n === i ? 'now' : i < n ? 'ok' : ''}">${I(n > i || done ? 'CircleCheck' : n === i ? 'CircleDot' : 'Circle', 15)}${s}</span>`).join('')}</div>
 <div class="pairmore"><span class="badge">${I('Smartphone', 21)}</span><div><b>浏览器配对</b><p class="sub">未安装 Clef 也可连接。首次连接需要在两台设备上确认。</p></div>${fill}${action('go:mobile', '查看手机端 ' + I('ArrowUpRight', 14))}</div>
 <div class="pairmore"><span class="badge">${I('CircleHelp', 20)}</span><div><b>扫码后没有反应？</b><p class="sub">可在外部浏览器中打开，或在 Clef App 内粘贴邀请。</p></div>${fill}${btn('fault', '连接诊断 ' + I('ChevronRight', 14), 'muted')}</div>`
}
function mobile() {
  const frame = (content, note) =>
    `<section class="phone"><div class="os">9:41${fill}${I('ChartNoAxesColumn', 14)}${I('Wifi', 14)}</div><div class="browser">${I('LockKeyhole', 12)}pair.example.invalid</div><div class="phonebody">${content}</div><div class="bottom">${note}</div><div class="homebar"></div></section>`
  const opening = `<img src="${logo}" alt="Clef"><h2>连接到这台 Mac</h2><p>打开 Clef，或直接在浏览器中<br>查看会话和回复消息。</p>
 ${action('mobile-web', '直接使用网页版', 'main')}${action('mobile-app', '打开 Clef App')}${action('mobile-browser', '在外部浏览器继续 ' + I('ArrowUpRight', 14), 'link')}`
  const verify = `<div class="symbol">${I('ShieldCheck', 31)}</div><h2>核对配对码</h2><p>请确认这台 Mac 上也显示<br>以下六位数字。</p><div class="digits">268 415</div>${action('mobile-ok', '数字一致，确认配对', 'main')}${action('mobile-cancel', '数字不一致，取消', 'link')}`
  const error = `<div class="symbol danger">${I('WifiOff', 30)}</div><h2>暂时无法连接</h2><p>请检查手机网络和电脑的连接状态，<br>并确认配对邀请仍然有效。</p>${action('mobile-retry', '重新连接', 'main')}${action('mobile-browser', '换用外部浏览器', 'link')}`
  const ok = `<div class="symbol">${I('CircleCheck', 30)}</div><h2>配对成功</h2><p>两端都已确认。现在可以<br>查看会话、聊天和回复。</p>${action('mobile-chat', '打开会话', 'main')}${action('mobile-reset', '重新演示', 'link')}`
  const connected = mobileStep === 'confirmed',
    retry = mobileStep === 'retry'
  return `<div class="devices">${frame(opening, '仅连接你信任的电脑。<br>邀请将在 2 分钟后失效。')}${frame(connected ? ok : verify, connected ? '可在电脑的“手机与中继”中撤销访问。' : '双方确认后才会允许访问。')}${frame(retry ? verify : error, retry ? '连接已恢复，请重新核对。' : '若邀请过期，请在电脑上重新生成。')}</div>`
}
function inspector() {
  return `<div class="inspector"><h2 class="row">会话详情${fill}${ib('inspect', 'X', '关闭详情')}</h2>
 ${[
   ['项目', project],
   ['执行端', 'Codex'],
   ['模型', catalog[current.model].name],
   ['思考强度', names[current.effort] || '默认'],
   ['权限', permissionNames[current.access]],
   ['上下文', '21%'],
 ]
   .map(([l, v]) => `<div class="inspectrow"><span>${l}</span><b>${esc(v)}</b></div>`)
   .join('')}
 <h3>工作区</h3>${item('branch', 'GitBranch', 'main', '项目主目录')}${item('go:dispatch', 'GitFork', '查看派发示例')}${item('go:pair', 'Smartphone', '连接手机')}</div>`
}
function render(bottom = false) {
  const y = $('.messages')?.scrollTop || 0,
    py = $('.prefs')?.scrollTop || 0
  const r = $('.side-list')?.scrollTop || 0
  review()
  app.className = [small ? 'small' : '', dark ? 'dark' : '', collapsed ? 'noRail' : ''].join(' ')
  const pref = scene === 'brand' ? brand : scene === 'pair' ? pairing : models
  app.innerHTML =
    scene === 'mobile'
      ? mobile()
      : rail() +
        `<main class="surface">${header()}${settingsPage() ? `<div class="prefs"><div class="prefbody">${pref()}</div></div>` : ['new', 'access'].includes(scene) ? newChat() : thread()}${drawer ? inspector() : ''}</main>`
  fit()
  if ($('.side-list')) $('.side-list').scrollTop = r
  if ($('.prefs')) $('.prefs').scrollTop = py
  if ($('.messages')) {
    const sc = $('.messages')
    const update = () =>
      $('.scrollbtn')?.classList.toggle('show', sc.scrollHeight - sc.clientHeight - sc.scrollTop > 44)
    sc.scrollTop = bottom ? sc.scrollHeight : y
    sc.onscroll = update
    update()
  }
  if (menu) showMenu()
  if (modal) showModal()
}
function notify(message) {
  clearTimeout(toastTimer)
  $('.bar-notice')?.remove()
  const n = document.createElement('div')
  n.className = 'bar-notice'
  n.role = 'status'
  n.textContent = message
  app.appendChild(n)
  toastTimer = setTimeout(() => n.remove(), 2700)
}

function item(act, ico, label, desc = '', checked = false, style = '') {
  return btn(
    act,
    `${I(ico, 17)}<span class="itemtxt"><b>${esc(label)}</b>${desc ? `<small>${esc(desc)}</small>` : ''}</span>${checked ? `<span class="tick">${I('Check', 17)}</span>` : ''}`,
    'item ' + style,
  )
}
const sep = '<div class="sep"></div>'
const refURL = (n) => '../figs/' + refs[n]
const compURL = (id) => 'screens/' + id + '.png'
const chooser = () => (anchor.startsWith('profile-') ? edit : current)
const trigger = () =>
  [...app.querySelectorAll(`[data-act="${anchor}"]`)].filter((b) => !b.closest('.pop,.sheet')).at(-1)
const searchbar = (label, id = 'filter') =>
  `<label class="filter">${I('Search', 16)}<input type="search" id="${id}" aria-label="${label}" placeholder="${label}" autocomplete="off"></label>`
function placeMenu() {
  const el = $('.pop'),
    b = trigger()
  if (!el || !b) return
  const box = app.getBoundingClientRect(),
    r = b.getBoundingClientRect()
  const x = (r.left - box.left) / scale,
    y = (r.top - box.top) / scale,
    w = r.width / scale,
    h = r.height / scale
  if (menu === 'models' || menu === 'efforts') el.style.width = Math.max(w, 266) + 'px'
  const left = menu.startsWith('quick') ? x + w - el.offsetWidth : x
  el.style.maxHeight = ''
  const up = y - 18,
    down = stageH - y - h - 18
  const above =
    (menu === 'access' && !anchor.startsWith('profile')) || (down < el.offsetHeight && up > down)
  el.style.maxHeight = Math.max(130, above ? up : down) + 'px'
  el.style.left = Math.min(stageW - el.offsetWidth - 10, Math.max(10, left)) + 'px'
  el.style.top =
    Math.max(9, Math.min(stageH - el.offsetHeight - 9, above ? y - el.offsetHeight - 8 : y + h + 8)) +
    'px'
}
function closeMenu(focus = false) {
  const target = menu ? trigger() : null
  $('.pop')?.remove()
  if (target) {
    target.classList.remove('on', 'chosen')
    target.setAttribute('aria-expanded', 'false')
    if (focus) target.focus({ preventScroll: true })
  }
  menu = ''
}
function openMenu(id, act) {
  if (menu === id && anchor === act) {
    closeMenu(true)
    return
  }
  closeMenu()
  menu = id
  anchor = act
  showMenu()
}
function showMenu() {
  const target = trigger()
  if (!target) {
    menu = ''
    return
  }
  target.classList.add(target.classList.contains('fieldbox') ? 'on' : 'chosen')
  target.setAttribute('aria-expanded', 'true')
  const box = document.createElement('div'),
    p = chooser()
  box.className = 'pop ' + menu
  box.setAttribute('role', 'menu')
  const intro = (t, extra = '') => `<div class="intro">${t}${extra}</div>`
  const efforts = () =>
    item('effort:default', 'SlidersHorizontal', '跟随默认', '', p.effort == null) +
    catalog[p.model].choices
      .map((i) =>
        item('effort:' + i, 'Activity', names[i], '', p.effort === i, p.effort === i ? 'picked' : ''),
      )
      .join('')
  const menuContent = {
    access: () =>
      intro('如何批准 Clef 的操作？', btn('help', '了解更多')) +
      item('access-set:0', 'Hand', '请求批准', '编辑外部文件和使用互联网时询问', p.access === 0) +
      item(
        'access-set:1',
        'SquareTerminal',
        '帮我批准',
        '仅自动批准确认安全的低风险操作',
        p.access === 1,
      ) +
      item(
        'access-set:2',
        'ShieldAlert',
        '完全访问权限',
        '可访问互联网和这台电脑上的任意文件',
        p.access === 2,
        'warn',
      ),
    models: () =>
      searchbar('搜索模型') +
      item('select-model:default', 'SlidersHorizontal', '跟随默认', '', p.model === 4) +
      catalog
        .map((m, i) =>
          i === 4
            ? ''
            : item('select-model:' + i, 'Box', m.name, '', p.model === i, p.model === i ? 'picked' : ''),
        )
        .join('') +
      sep +
      item('custom', 'Pencil', '自定义模型'),
    efforts: () => intro('思考强度') + efforts(),
    'quick-model': () =>
      intro('会话配置', btn('go:model', '管理配置')) +
      profiles
        .map((v, i) =>
          item(
            'use-profile:' + i,
            'Box',
            v.alias,
            catalog[v.model].name + ' · ' + (names[v.effort] || '默认'),
            p.id === v.id,
          ),
        )
        .join('') +
      sep +
      item('quick-models', 'Boxes', '模型', catalog[p.model].name) +
      item('quick-effort', 'Activity', '思考强度', names[p.effort] || '跟随默认'),
    'quick-models': () => menuContent.models(),
    'quick-effort': () => menuContent.efforts(),
    add: () =>
      item('file', 'Paperclip', '添加附件') +
      item('mention', 'AtSign', '引用文件、会话或执行端') +
      sep +
      item('limits', 'Lock', '附加限制', permLimit === '无' ? '只读或计划' : permLimit),
    mention: () =>
      intro('文件') +
      item('attach:README.md', 'FileText', 'README.md') +
      intro('会话') +
      item('attach:重构遗留问题排查', 'MessageCircle', '重构遗留问题排查') +
      intro('委派 · 选择只填入目标') +
      item('who:Claude', 'SquareTerminal', 'Claude') +
      item('who:Codex', 'Terminal', 'Codex'),
    limits: () =>
      intro('附加限制') +
      ['无', '只读', '计划']
        .map((n, i) => item('limit:' + n, ['Unlock', 'Eye', 'ListChecks'][i], n, '', permLimit === n))
        .join(''),
    project: () =>
      intro('项目与工作区') +
      ['Clef', '设计工作室', '临时工作区']
        .map((n) => item('choose-project:' + n, 'Folder', n, '', project === n))
        .join('') +
      sep +
      item('folder', 'FolderOpen', '打开目录') +
      item('path', 'Copy', '复制路径'),
    machine: () =>
      intro('设备') +
      item('machine-info', 'Monitor', '此计算机', '本机引擎已连接', true) +
      item('go:pair', 'Smartphone', '连接手机'),
    network: () =>
      item('net:中继', 'Cloud', '自有中继域名', '已验证 · 演示环境', scope !== '本机') +
      item('net:本机', 'Wifi', '局域网 · 此计算机', 'HTTPS 证书已受信 · 演示环境', scope === '本机') +
      item('net:离线', 'WifiOff', '模拟网络不可用'),
    branch: () =>
      intro('Git 工作区') +
      item('path', 'GitBranch', 'main', '项目主目录', true) +
      sep +
      item('folder', 'FolderOpen', '打开工作区') +
      item('path', 'Copy', '复制路径'),
    sort: () =>
      item('go:chat', 'MessageSquare', '最近会话') +
      item('go:dispatch', 'CircleDot', '未读') +
      item('inbox', 'Inbox', '需要你'),
    topic: () => item('inspect', 'Info', '查看会话详情') + item('go:dispatch', 'GitFork', '派发示例'),
    more: () =>
      item('inspect', 'PanelRight', '会话详情') +
      item('copy', 'Copy', '复制回答') +
      item('inbox', 'Inbox', '查看待处理事项'),
    provider: () =>
      item('codex', 'Terminal', 'Codex', '示例目录', true) +
      item('unavailable', 'Cloud', 'Claude', '目录加载失败，点击重试'),
    fault: () =>
      item('failed', 'WifiOff', '网络不可达') +
      item('expired', 'Clock3', '邀请已过期') +
      item('app-only', 'Smartphone', '网页证书不受信'),
  }
  box.innerHTML = menuContent[menu]()
  box.querySelectorAll('button').forEach((b) => b.setAttribute('role', 'menuitem'))
  app.appendChild(box)
  placeMenu()
  if (!plain) box.querySelector('input')?.focus({ preventScroll: true })
  if ($('.prefs'))
    $('.prefs').onscroll = () => {
      if (!menu) return
      const r = trigger()?.getBoundingClientRect(),
        v = $('.prefs').getBoundingClientRect()
      if (r && (r.bottom < v.top || r.top > v.bottom)) closeMenu()
      else placeMenu()
    }
}
function display(id) {
  closeMenu()
  modal = id
  showModal()
}
function showModal() {
  $('.modalwash')?.remove()
  const mod = document.createElement('div')
  mod.className = 'modalwash'
  const cancel = action('dismiss', '取消')
  const content = {
    help: [
      '审批与附加限制',
      '请求批准会将执行端的审批请求交给你。帮我批准只代答明确允许的低风险请求，其他请求仍需你确认。无可靠审批回调时不可选。\n通过输入框的「＋」可以开启只读或计划。父会话的限制继续生效，派发与合并需单独授权。',
    ],
    approve: [
      '确认提高权限？',
      `切换为“${permissionNames[approval?.mode]}”后，${approval?.mode === 2 ? '执行端将有权访问网络和本机文件。' : '明确允许的低风险请求可由 Clef 批准。'}现有只读、计划和父会话限制仍然有效。`,
      cancel + action('approve', '确认切换', 'main'),
    ],
    custom: [
      '自定义模型',
      '仅在目录中找不到所需模型时输入 ID。思考强度将先跟随默认。',
      cancel + action('set-custom', '使用此模型', 'main'),
      '<label class="filter"><input id="custom-id" aria-label="模型 ID" maxlength="48" placeholder="输入模型 ID"></label>',
    ],
    remove: [
      '删除这份配置？',
      '只移除此界面稿中的示例配置。',
      cancel + action('delete-ok', '删除', 'main'),
    ],
    search: [
      '搜索聊天',
      '',
      action('dismiss', '关闭'),
      searchbar('按名称搜索', 'search') +
        item('go:chat', 'MessageCircle', '重构遗留问题排查') +
        item('go:dispatch', 'GitFork', '检查测试覆盖范围') +
        item('inbox', 'Inbox', '整理会话变更记录'),
    ],
    overview: [
      '会话总览',
      '',
      action('dismiss', '关闭'),
      item('go:chat', 'MessageCircle', '重构遗留问题排查', '已完成') +
        item('go:dispatch', 'GitFork', '检查测试覆盖范围', '1 个子会话 · 已完成') +
        item('inbox', 'Inbox', '整理会话变更记录', '需要确认 · 1 条未读'),
    ],
    'batch-result': [
      '界面调整和回归测试',
      'Codex · 界面调整 · 请求批准\n.clef/worktrees/界面-32de\n\nClaude · 回归测试 · 请求批准\n.clef/worktrees/测试-473a\n\n两个子会话均已完成。合并前需要另行确认。',
    ],
    child: [
      '检查测试覆盖范围',
      'Claude · 已完成 · 请求批准\n已运行单元测试，发现总览页仍在查找旧的状态标签。建议更新断言后复测。\n工作树　.clef/worktrees/检查测试-a17c\n结果已回传。尚未合并。',
    ],
    unavailable: [
      '无法读取 Claude 的模型目录',
      '已保留当前配置和已保存的模型 ID。请检查执行端的安装和登录状态，再尝试刷新目录。',
      cancel + action('refresh', '重试', 'main'),
    ],
    'app-only': [
      '网页配对暂不可用',
      '浏览器无法验证此电脑的 HTTPS 证书。请使用 Clef App 内的扫码入口，或换用已配置的可信中继。',
      action('dismiss', '知道了', 'main'),
    ],
    'mobile-app': [
      '未找到 Clef App',
      '可以直接在浏览器中继续，不需要安装 App。若已安装，可返回 App 扫码或粘贴邀请。',
      cancel + action('mobile-web', '使用网页版', 'main'),
    ],
    'mobile-browser': [
      '在外部浏览器中继续',
      '点击当前浏览器右上角的更多菜单，选择“在浏览器打开”。也可以复制一次性链接，到系统浏览器中打开。',
      cancel + action('pair-copy', '复制地址', 'main'),
    ],
    'mobile-cancel': [
      '配对已取消',
      '本次邀请不再有效。请回到电脑端重新生成二维码。',
      action('go:pair', '返回电脑端', 'main'),
    ],
    devices: [
      '我的设备',
      'iPhone · 浏览器　已连接\n允许查看会话、聊天和回复。网页端无法进行审批或合并。',
      action('dismiss', '关闭') + action('revoke', '撤销访问'),
    ],
    dictate: [
      '语音输入',
      '此处展示听写入口，界面稿不会请求麦克风权限。若系统听写未开启，产品将说明如何启用。',
    ],
    file: [
      '添加附件',
      '选择示例附件预览消息。界面稿不会读取本地文件。',
      cancel + action('attach:需求说明.md', '添加示例文件', 'main'),
    ],
    'reply-info': [
      '消息信息',
      '执行端　Codex\n模型　' +
        catalog[current.model].name +
        '\n思考强度　' +
        (names[current.effort] || '默认') +
        '\n耗时　11 分钟 22 秒',
    ],
    missing: [
      '要派发给哪个执行端？',
      '未识别指定的执行端。原消息已保留，选定后可以修改再发送。',
      cancel + action('who:Claude', '填入 Claude', 'main'),
    ],
  }
  const [title, body, actions, extra] = content[modal] || ['界面预览', '示例操作只影响当前预览。']
  mod.innerHTML = `<section class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h2 class="row">${esc(title)}${fill}${ib('dismiss', 'X', '关闭')}</h2>${body ? `<p>${esc(body)}</p>` : ''}${extra || ''}<div class="actions">${actions || action('dismiss', '知道了', 'main')}</div></section>`
  app.appendChild(mod)
  ;(mod.querySelector('input') || mod.querySelector('button')).focus({ preventScroll: true })
}

let pendingStatus = 'waiting'
function inboxContent() {
  return (
    user('请整理会话变更记录，先告诉我需要修改哪些内容。') +
    `<p>我检查了变更记录。两处说明与当前版本不符，下面是需要你确认的操作。</p>${summary([0])}
 <div class="callout"><div class="row">${I('ShieldCheck', 18)}<b>更新变更记录</b><span class="tag">${pendingStatus === 'waiting' ? '请求批准' : pendingStatus === 'denied' ? '已拒绝' : '已允许'}</span></div><div class="hint">仅修改此项目的 CHANGELOG.md，补充会话和模型配置的变更。</div>${pendingStatus === 'waiting' ? `<div class="row">${btn('expand:diff', I('FileDiff', 15) + '查看变更 ' + arrow, 'muted')}${fill}${action('deny', '拒绝')}${action('allow', '允许这一次', 'main')}</div>` : ''}${expanded.has('diff') ? '<div class="thread">+ 会话工具输出默认折叠<br>+ 思考强度随所选模型更新</div>' : ''}</div>
 <p>配对说明还缺少一个细节，需要先确定读者的使用环境。</p><div class="callout"><div class="row">${I('CircleHelp')}<b>要把哪些入口写进配对说明？</b></div><div class="hint">可选择下方建议，或者直接在会话里回复。</div><div class="row">${action('suggest:全部写入', '全部写入')}${action('suggest:先写网页配对', '先写网页配对')}</div></div>`
  )
}
function send() {
  const prompt = draft.trim()
  if (!prompt) {
    if (['new', 'access'].includes(scene)) display('dictate')
    return
  }
  const single = /^(?:请|帮我|请帮我)?派发\s*(Claude|Codex|Antigravity)?\s*(?:一个|1个)?\s*子会话/i.exec(
    prompt,
  )
  const batch = /^(?:请|帮我|请帮我)?派发\s*(?:两个|2个|多个)\s*子会话/.test(prompt)
  const neg = /不要|不允许|无需|别派发|不派发|禁止|[「“"『`]|是什么意思|怎么写|日志中/.test(prompt)
  const record = { prompt, text: '我会在当前会话里处理这条消息。没有创建子会话。' }
  if (!neg && batch) record.kind = 'pending'
  else if (!neg && single) {
    record.kind = 'single'
    record.who = single[1] || 'Codex'
  } else if (!neg && /^派发.+子会话/.test(prompt)) {
    display('missing')
    return
  }
  if (!['chat', 'dispatch', 'inbox'].includes(scene)) {
    navHistory.push(scene)
    navFuture = []
    scene = 'chat'
    activePage = 'custom'
    if (!plain) location.hash = 'chat'
  }
  conversation.push(record)
  draft = ''
  added = []
  render(true)
  $('#message')?.focus({ preventScroll: true })
}
function accessChange(p, mode) {
  if (mode > p.access) {
    approval = { p, mode }
    display('approve')
    return
  }
  p.access = mode
  render()
}
function chooseModel(p, index) {
  const reset = p.effort !== null && !catalog[index].choices.includes(p.effort)
  p.model = index
  if (reset) {
    p.effort = null
    p.changed = true
  }
  render()
  if (reset) notify('已清除不兼容的思考强度，暂时跟随默认。')
}
function configureProfile(i) {
  selected = i
  edit = i === -1 ? { ...profiles[0], alias: '', id: '' } : { ...profiles[i] }
  render()
  if (i === -1) $('#alias')?.focus()
}
function clickButton(b) {
  const [act, v] = b.dataset.act.split(':')
  const p = chooser()
  if (menu && act === anchor && act.startsWith('profile-')) {
    closeMenu(true)
    return
  }
  if (
    [
      'project',
      'access',
      'machine',
      'branch',
      'add',
      'quick-model',
      'provider',
      'network',
      'fault',
      'sort',
      'more',
      'topic',
      'limits',
    ].includes(act) &&
    !b.closest('.pop,.sheet')
  ) {
    openMenu(act, act)
    return
  }

  closeMenu()
  modal = ''
  $('.modalwash')?.remove()
  switch (act) {
    case 'go':
      go(v)
      return
    case 'prev':
    case 'next':
      go(
        scenes[
          (scenes.findIndex((s) => s[0] === scene) + (act === 'next' ? 1 : -1) + scenes.length) %
            scenes.length
        ][0],
      )
      return
    case 'back':
    case 'forward': {
      const a = act === 'back' ? navHistory : navFuture,
        c = act === 'back' ? navFuture : navHistory
      if (a.length) {
        c.push(scene)
        go(a.pop(), false)
      } else notify('没有更多浏览记录')
      return
    }
    case 'size':
      small = !small
      break
    case 'theme':
      dark = !dark
      break
    case 'zoom':
      zoom = !zoom
      break
    case 'reference': {
      const n = scenes.find((s) => s[0] === scene)[2]
      $('#reference img').src = refURL(n)
      $('#proposal').src = compURL(
        scene + '-' + (dark ? 'dark' : 'light') + '-' + (small ? 'small' : 'wide'),
      )
      $('#compare-title').textContent =
        '1.0.0 方案 · ' + (dark ? '深色' : '浅色') + ' · ' + (small ? '860 × 580' : '1440 × 900')
      $('#reference strong').textContent = `图 ${n} · ${n === 1 ? '现状' : '目标'}`
      $('#reference').showModal()
      return
    }
    case 'collapse':
      collapsed = !collapsed
      break
    case 'inspect':
      drawer = !drawer
      break
    case 'new-project':
      project = '设计工作室'
      go('new')
      return
    case 'choose-project':
      project = v
      break
    case 'profile-model':
    case 'profile-effort':
    case 'profile-access':
      openMenu(
        { 'profile-model': 'models', 'profile-effort': 'efforts', 'profile-access': 'access' }[act],
        act,
      )
      return
    case 'select-model':
      chooseModel(p, v === 'default' ? 4 : Number(v))
      return
    case 'effort':
      p.effort = v === 'default' ? null : Number(v)
      p.changed = false
      break
    case 'quick-models':
    case 'quick-effort':
      openMenu(act, 'quick-model')
      return
    case 'set-custom': {
      const value = custom.trim()
      if (!/^[a-z0-9._:/-]{1,48}$/i.test(value)) {
        display('custom')
        notify('请输入有效的模型 ID')
        return
      }
      let i = catalog.findIndex((m) => m.id === value)
      if (i < 0) i = catalog.push({ name: value, id: value, choices: [] }) - 1
      chooseModel(p, i)
      return
    }
    case 'custom':
      custom = ''
      display('custom')
      return
    case 'use-profile': {
      const next = profiles[Number(v)]
      if (next.access > current.access) {
        approval = { profile: next, mode: next.access }
        display('approve')
        return
      }
      current = { ...next }
      break
    }
    case 'access-set':
      accessChange(p, Number(v))
      return
    case 'approve':
      if (approval.profile) current = { ...approval.profile }
      else approval.p.access = approval.mode
      approval = null
      break
    case 'limits':
    case 'mention':
      openMenu(act, 'add')
      return
    case 'limit':
      permLimit = v
      break
    case 'choose-profile':
      configureProfile(Number(v))
      return
    case 'add-profile':
      configureProfile(-1)
      return
    case 'cancel-profile':
      configureProfile(Math.max(selected, 0))
      return
    case 'save-profile': {
      if (
        !edit.alias.trim() ||
        profiles.some((s, i) => s.alias === edit.alias.trim() && selected !== i)
      ) {
        notify('请输入不重复的配置别名')
        return
      }
      if (selected === -1) {
        selected = profiles.length
        edit.id = 'profile-' + Date.now()
      }
      edit.changed = false
      edit.alias = edit.alias.trim()
      profiles[selected] = { ...edit }
      if (edit.id === current.id) current = { ...edit }
      render()
      notify('配置已保存在本次预览中')
      return
    }
    case 'fast':
    case 'rules':
      edit[act] = !edit[act]
      break
    case 'delete-profile':
      display('remove')
      return
    case 'delete-ok':
      if (selected > 0) {
        if (current.id === edit.id) current = { ...profiles[0] }
        profiles.splice(selected, 1)
      }
      configureProfile(0)
      return
    case 'refresh':
      notify('示例目录已刷新，已保留当前配置')
      return
    case 'search':
    case 'overview':
    case 'help':
    case 'batch-result':
    case 'child':
    case 'unavailable':
    case 'app-only':
    case 'mobile-app':
    case 'mobile-browser':
    case 'mobile-cancel':
    case 'dictate':
    case 'file':
    case 'reply-info':
      display(act)
      return
    case 'dismiss':
      approval = null
      return
    case 'inbox':
      go('inbox')
      return
    case 'allow':
    case 'deny':
      pendingStatus = act === 'allow' ? 'allowed' : 'denied'
      break
    case 'suggest':
      draft = v
      render()
      $('#message')?.focus()
      return
    case 'bottom':
      $('.messages')?.scrollTo({ top: $('.messages').scrollHeight, behavior: 'smooth' })
      return
    case 'send':
      send()
      return
    case 'expand':
      if (expanded.has(v)) expanded.delete(v)
      else expanded.add(v)
      break
    case 'try-batch':
      activePage = 'pending'
      conversation = []
      break
    case 'accept-plan':
    case 'decline-plan': {
      const msg = conversation[Number(b.closest('[data-order]')?.dataset.order)]
      if (msg && msg.kind === 'pending') {
        if (act === 'accept-plan') msg.kind = 'batch'
        else {
          delete msg.kind
          msg.text = '已取消，没有派发子会话。'
        }
      } else activePage = act === 'accept-plan' ? 'batch' : 'declined'
      render(true)
      return
    }
    case 'who':
      draft = /^派发.+子会话/.test(draft)
        ? draft.replace(/^派发.+?子会话/, '派发 ' + v + ' 子会话')
        : draft.replace(/@$/, '') + '@' + v + ' '
      render()
      $('#message')?.focus()
      return
    case 'attach':
      draft = draft.replace(/@$/, '')
      if (!added.includes(v)) added.push(v)
      break
    case 'remove':
      added.splice(Number(v), 1)
      break
    case 'net':
      if (v === '离线') pairStep = 'failure'
      else {
        scope = v
        pairStep = 'wait'
      }
      break
    case 'expired':
    case 'failed':
      pairStep = act === 'expired' ? 'expired' : 'failure'
      break
    case 'pair-reset':
    case 'revoke':
      pairStep = 'wait'
      break
    case 'pair-next':
      if (pairStep === 'success') {
        display('devices')
        return
      }
      pairStep = {
        wait: 'opened',
        opened: 'handshake',
        handshake: 'verify',
        verify: 'success',
        failure: 'handshake',
        expired: 'wait',
      }[pairStep]
      break
    case 'pair-copy':
      notify('演示码不含真实邀请，未写入剪贴板。')
      return
    case 'mobile-ok':
      mobileStep = 'confirmed'
      break
    case 'mobile-web':
      mobileStep = 'start'
      render()
      notify('请在中间的手机上核对配对码。')
      return
    case 'mobile-reset':
      mobileStep = 'start'
      break
    case 'mobile-retry':
      mobileStep = 'retry'
      break
    case 'mobile-chat':
      go('chat')
      return
    case 'sample':
      notify('这是侧栏示例。选择“重构遗留问题排查”体验会话。')
      return
    case 'path':
    case 'folder':
      notify(project + ' · 项目目录')
      return
    case 'copy':
      notify('此预览不会写入剪贴板。')
      return
    case 'machine-info':
    case 'codex':
      return
    default:
      notify('此处仅作界面展示。')
      return
  }
  render()
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]')
  if (b) {
    if (b.dataset.act === 'close-reference') {
      $('#reference').close()
      return
    }
    if (['theme', 'size', 'zoom', 'reference'].includes(b.dataset.act)) {
      const keep = menu,
        was = anchor
      clickButton(b)
      if (keep) {
        anchor = was
        menu = keep
        showMenu()
      }
    } else clickButton(b)
  } else if (e.target.classList.contains('modalwash')) {
    modal = ''
    e.target.remove()
  } else if (menu && !e.target.closest('.pop')) closeMenu()
})
document.addEventListener('input', (e) => {
  const el = e.target
  if (el.id === 'message') {
    draft = el.value
    const b = $('[data-act=send]'),
      voice = !draft.trim() && ['access', 'new'].includes(scene)
    b.innerHTML = I(voice ? 'AudioLines' : 'ArrowUp', 19)
    b.title = voice ? '语音输入' : '发送'
    b.setAttribute('aria-label', b.title)
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
    if (draft.endsWith('@') && !menu) openMenu('mention', 'add')
    else if (menu === 'mention' && !draft.endsWith('@')) closeMenu()
  }
  if (el.id === 'alias') edit.alias = el.value
  if (el.id === 'rules') edit.ruleText = el.value
  if (el.id === 'custom-id') custom = el.value
  if (el.id === 'filter' || el.id === 'search') {
    const items = el.closest('.pop,.sheet').querySelectorAll('.item')
    items.forEach((b) => {
      b.hidden =
        !b.textContent.toLowerCase().includes(el.value.trim().toLowerCase()) &&
        !b.matches('[data-act=custom]')
    })
    placeMenu()
  }
})
document.addEventListener('keydown', (e) => {
  if (e.isComposing || $('#reference').open) return
  if (e.key === 'Escape') {
    if (modal) {
      modal = ''
      $('.modalwash')?.remove()
    } else if (menu) closeMenu(true)
    else if (drawer) {
      drawer = false
      render()
    }
    return
  }
  const list = modal ? $('.sheet') : $('.pop')
  if (list && ['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key) && !e.altKey) {
    const options = [...list.querySelectorAll('.item:not([hidden])')]
    if (e.key === 'Enter') {
      if (e.target.id === 'custom-id') {
        e.preventDefault()
        $('[data-act=set-custom]').click()
      } else if (e.target.tagName === 'INPUT') {
        e.preventDefault()
        options[0]?.click()
      }
    } else if (options.length) {
      e.preventDefault()
      const index = options.indexOf(document.activeElement)
      options[
        index < 0
          ? e.key === 'ArrowDown'
            ? 0
            : options.length - 1
          : (index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
      ].focus()
    }
    return
  }
  if (modal) return
  if (e.target.id === 'message' && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    send()
  }
  if ((e.metaKey || e.ctrlKey) && ['k', 'n'].includes(e.key.toLowerCase())) {
    e.preventDefault()
    if (e.key.toLowerCase() === 'k') display('search')
    else go('new')
  }
})
window.addEventListener('resize', fit)
window.addEventListener('hashchange', () => {
  if (!plain && location.hash.slice(1) !== scene) go(location.hash.slice(1) || 'new', false)
})
go(scenes.find((v) => v[0] === (params.get('scene') || location.hash.slice(1)))?.[0] || 'new', false)
