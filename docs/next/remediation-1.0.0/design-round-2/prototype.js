/* Offline visual review. All sample sessions and actions live in this page only. */
const $ = sel => document.querySelector(sel)
const app = $('#app'), params = new URLSearchParams(location.search)
const sample = ['summary','chat','diff','terminal']
const shots = [
 ['summary','主会话概括','会话与编排','图 8','左栏只列运行中的会话。点右侧任一任务查看详情，点批次名称切换 Run。',8],
 ['child','子会话详情','会话与编排','图 8','面包屑返回主会话。子会话和执行记录各有位置，详情保留上次浏览的批次。',8],
 ['chat','两轮对话','会话与编排','图 7','点「执行了 1 项操作」展开过程，点文件名核对首轮差异。普通聊天默认收起右栏。',7],
 ['diff','本轮与会话变更','会话与编排','图 7','点「本轮」查看追问这一轮的 0 项变更，切回「本会话」查看首轮改动。',7],
 ['history','历史会话','会话与编排','图 9','任务按时间排列，以首条有效消息区分同一执行端下的会话。试试搜索「上传」。',9],
 ['native','执行端原生代理','会话与编排','图 9','同轮的代理活动与工具调用分开呈现。点「执行详情」查看调用记录。',9],
 ['delegate','聊天内派发','会话与编排','图 9','演示目标已匹配时的派发与结果回传。选择「查看对话」进入受管子会话。',9],
 ['clarify','派发目标待确认','会话与编排','图 9','找不到指定的执行端时保留请求，由用户选择目标。不会自动改投其他执行端。',9],
 ['new','新聊天','输入与偏好','图 1','切换项目或直接输入。试试点击输入框上方的工作区，或左下角的权限。',1],
 ['project','工作区选择','输入与偏好','图 1','搜索或切换示例项目。同名项目用短路径区分，悬停显示完整路径。',1],
 ['photos','多图输入','输入与偏好','图 2、3','点击缩略图放大，右上角可单独移除。图片使用本轮设计稿。',3],
 ['viewer','大图预览','输入与偏好','图 2、3','左右方向键切换图片，点放大查看细节，Esc 返回输入框。',2],
 ['sent','已发送图片','输入与偏好','图 2、3','图片跟随对应的用户消息，点击仍可浏览大图。历史附件不可用时保留文件名。',2],
 ['model','模型与思考强度','输入与偏好','图 4','拖动滑杆或点选档位，点击模型名称切换示例模型。显示值跟随选择。',4],
 ['context','上下文用量','输入与偏好','图 5','输入框右下角显示当前上下文占比，聚焦或悬停圆环查看已用量和总量。',5],
 ['access','三项权限','输入与偏好','权限反馈','切换审批方式，菜单始终只有三项。这里的操作仅改变设计稿。',0],
 ['settings','设置中的权限','输入与偏好','权限反馈','与输入框共用三项权限，查看旧配置和受限执行端的提示方式。',0],
 ['terminal','精简终端','工具与状态','图 6','悬停标签查看目录和 PID。可以模拟新建、切换或关闭终端，不会执行命令。',6],
 ['running','运行中的任务','工具与状态','图 8','点右侧任务查看进度，或切回历史批次。正在运行的会话在左栏只占一行。',8],
 ['needs','需要你','工具与状态','图 8','单独等待确认的任务集中在此处。点选待处理事项，预览审批与冲突信息。',8]
]
const scenes = Object.fromEntries(shots.map(s=>[s[0],s]))
const original = window.reviewReferences || {}
const plain = params.get('plain')==='1'
let dark=params.get('theme')==='dark', narrow=params.get('size')==='small', full=false, natural=false
let active, page, pop='', pane='', hideNav=false, doneOpen=false, manual=false
let overlay=-1, scale=1, selected=0, step=false, scope='all', detail=false, expanded=false
let project='Clef', permission=2, intensity=3, fast=false, model='GPT-6.3 Astra', menuModel=false
let pictures=[], draft='', prev=[], forward=[], tasksOpen=true, navHistory=false, terminalTabs=[1], term=1, filter='', callInfo=false, focusTurn=false
let toastTimer
const safe = v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icon=(name,size=17,cls='')=>`<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.72" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]||ICONS.Circle}</svg>`
const btn=(action,body,cls='',title='')=>`<button class="${cls}" data-act="${action}" ${title?'title="'+safe(title)+'" aria-label="'+safe(title)+'"':''}>${body}</button>`
const ib=(act,i,t,s=17,c='')=>btn(act,icon(i,s),'ib '+c,t)
const go=(k,b,c='')=>btn('go:'+k,b,c)
const logo=(s=22)=>`<img width="${s}" height="${s}" alt="" src="assets/clef.png" class="logo">`
const dot=(className='')=>`<i class="dot ${className}"></i>`
const line='<i class="grow"></i>'
const ce=(label,act)=>btn(act,label+icon('ChevronDown',13),'small-button')
const spinner=()=>'<i class="spin"></i>'
const total=shots.length
const imageURL=id=>`assets/${id}.png`
const routes = {project:'new',photos:'new',viewer:'new',model:'new',access:'new',context:'chat',diff:'chat'}
const isSmall=()=>narrow || (plain&&innerWidth<1130)
let childOrigin='summary', targetChoice='', childScroll=0, childGroup=false, hiddenGroups=new Set()
function start(id,record=true,keep=false){
 if(!scenes[id]) id='summary'
 if(id==='summary')liveIndex=0
 if(active && record && active!==id){prev.push(active);forward=[]}
 if(id==='child'&&['running','summary','delegate'].includes(active)) {childOrigin=active;childScroll=$('.scroller')?.scrollTop||0;childGroup=doneOpen}
 const returning=active==='child'&&id===childOrigin
 if(id==='clarify')targetChoice=''
 if(id==='child'&&!keep) {selected=0;childOrigin='summary'}
 active=id; page=routes[id]||id
 pop=['project','access','model','context','settings'].includes(id)?id:''
 pane=({summary:'children',running:'children',delegate:'children',diff:'changes',native:'agents',child:'children'})[id]||''
 if(isSmall()&&id==='child')pane=''
 hideNav=false;manual=false;menuModel=false;step=false;detail=false;expanded=false
 overlay=id==='viewer'?0:-1;scale=1;scope='all';filter='';callInfo=false;focusTurn=false
 if(id!=='child'){selected=0;tasksOpen=true;hiddenGroups.clear()}
 if(!keep)doneOpen=returning?childGroup:!isSmall()
 if(id==='child'&&isSmall())doneOpen=false
 pictures=['photos','viewer'].includes(id)?[...sample]:id==='model'?[...sample.slice(0,3)]:id==='sent'?[...sample.slice(0,2)]:[]
 draft=pictures.length&&id!=='sent'?'请对比这几张截图，整理桌面端的布局和交互问题。':''
 if(id==='running')selected=0
 if(location.hash.slice(1)!==id)history.replaceState(null,'','#'+id)
 draw()
 if(returning&&$('.scroller'))$('.scroller').scrollTop=childScroll
}
function layout(){
 const mainFull=plain||full
 document.body.classList.toggle('plain',mainFull)
 document.body.classList.toggle('natural',natural)
 const W=plain?innerWidth:narrow?940:Math.max(1170, Math.min(1620,innerWidth-(mainFull?0:40)))
 const H=plain?innerHeight:narrow?670:Math.max(760,Math.min(990,innerHeight-(mainFull?0:104)))
 const ratio=(plain||natural)?1:Math.min((innerWidth-(mainFull?0:28))/W,(innerHeight-(mainFull?0:96))/H,1)
 const b=$('#bounds')
 Object.assign(b.style,{width:W*ratio+'px',height:H*ratio+'px'})
 Object.assign(app.style,{width:W+'px',height:H+'px',transform:'scale('+ratio+')'})
 app.classList.toggle('compact',W<1130)
 app.classList.toggle('short',H<750)
 app.classList.toggle('dark',dark)
}
function review(){
 const index=shots.findIndex(x=>x[0]===active),s=shots[index]
 $('#review').innerHTML=`<div class="r-brand">${logo(23)} Clef <span>桌面端设计评审</span><em>第二轮</em></div>
 <div class="r-middle">${ib('prev','ChevronLeft','上一张',17)}${btn('index',`<small>${String(index+1).padStart(2,'0')} / ${total}</small>${s[1]} ${icon('ChevronDown',14)}`,'picker')}${ib('next','ChevronRight','下一张',17)}</div>
 <div class="r-tools">${Object.keys(original).length&&s[5]?btn('compare',icon('SquareSplitHorizontal',16)+' <span>对照原图</span>','r-tool'):''}${btn('narrow',icon(narrow?'Monitor':'PanelLeft',16)+' <span>'+(narrow?'宽屏':'窄窗')+'</span>','r-tool '+(narrow?'r-on':''))}${ib('theme',dark?'Sun':'Moon',dark?'切换浅色':'切换深色')}${btn('natural',natural?'适应':'1:1','r-tool pixel'+(natural?' r-on':''),'切换原尺寸查看')}${ib('fullscreen','Maximize','沉浸查看 · Esc 退出')}</div>`
 $('#guide').innerHTML=`<span>${s[3]}</span><div>${s[4]}</div>${line}<small>仅作演示</small><kbd>←</kbd><kbd>→</kbd> 切换画面`
}
const navs=[['new','SquarePen','新聊天','⌘ N'],['history','Search','搜索','⌘ K'],['summary','LayoutGrid','总览',''],['running','Activity','全局实时',''],['needs','Inbox','需要你','2']]
const runningTasks=['优化图片上传体验','整理移动端配对流程']
function sidebar(){
 const n=page==='child'? childOrigin:page
 return `<aside class="nav"><div class="brand"><div class="traffic"><i></i><i></i><i></i></div>${logo(23)}<strong>Clef</strong>${line}${ib('left','PanelLeft','收起侧栏',16)}</div>
 <nav>${navs.map(([id,ic,name,key])=>btn(id==='history'?'search':'go:'+id,icon(ic,17)+name+line+(key==='2'?'<b class="badge">2</b>':'<small>'+key+'</small>'),'navrow '+(page===id&&['needs','new'].includes(page)?'on':''))).join('')}</nav>
 <div class="navsection">运行中 <span>2</span>${line}${ib('toggleLive',navHistory?'ChevronRight':'ChevronDown','展开或收起',14)}</div>
 ${!navHistory?runningTasks.map((x,i)=>btn('live:'+i,spinner()+`<span>${x}</span>${line}<small>${i?'4 分':'12 分'}</small>`,'navrow task '+(n==='running'&&liveIndex===i?'on':''))).join(''):''}
 <div class="rule"></div>${go('history',icon('History',17)+'历史会话'+line+icon('ChevronRight',14),'navrow hist '+(n==='history'?'on':''))}
 ${line}<div class="navbottom">${dot('green')}本机引擎已连接${line}${ib('go:settings','Settings','设置',17,page==='settings'?'on':'')}</div></aside>`
}
function titlebar(){
 const titles={sent:'检查桌面端的会话布局',clarify:'确认子会话执行端',summary:'按 v2 设计重建桌面版',new:'',chat:'写入并检查 acceptance.txt',history:'历史会话',terminal:'终端',delegate:'检查移动端打包配置',native:'你能为我做什么',running:runningTasks[liveIndex],needs:'需要你',settings:'设置'}
 const title=page==='child'?go(childOrigin,childOrigin==='running'?'运行中':childOrigin==='delegate'?'检查移动端打包配置':'Run 11','backlink')+icon('ChevronRight',14)+safe(getJobs()[selected][0]):titles[page]
 return `<div class="titlebar">${hideNav||isSmall()&&pane?ib('left','PanelLeft','显示侧栏'):''}${ib('back','ChevronLeft','返回',18)}${ib('forward','ChevronRight','前进',18,forward.length?'':'faint')}<div class="title">${title||''}</div>
 ${line}${ib('go:terminal','SquareTerminal','终端',17,page==='terminal'?'on':'')}${ib('files','FolderClosed','项目文件',17)}<i class="vline"></i>${ib('right','PanelRight','切换右侧栏',17,pane?'on':'')}</div>`
}
const jobs=[
 ['设计系统外壳与编排树','paused','布局与导航','主窗口、侧栏和会话树的布局调整还未完成。'],
 ['对话式会话版面','paused','聊天体验','还需核对长会话的折叠与滚动位置。'],
 ['设置版面','paused','设置','设置分组和权限入口仍需检查。'],
 ['主会话页','done','会话','已完成主会话的进度概括与批次选择。'],
 ['子会话对话页','done','会话','已完成子会话内容、工具记录与结果回传。'],
 ['首页总览与实时','done','导航','已接入总览与实时状态显示。'],
 ['新建与派发','done','聊天体验','已接入新聊天与会话内派发入口。'],
 ['审批与合并','done','工作树','已接入审批、冲突检查和合并详情。'],
 ['设置与引导','done','设置','已完成设置入口与首次使用引导。'],
 ['状态与面板','done','桌面端','已完成状态面板与折叠交互。'],
 ['界面集成','done','集成','已完成桌面端各页面的集成。'],
 ['真实数据复验','done','验证','已完成已有会话的数据回放。'],
 ['激活与待合并修复','done','修复','已修复激活与待合并入口。']
]
const names={paused:'已中断',done:'已完成',active:'运行中',queued:'等待依赖',pending:'待确认'}
const stateIcon=(s,z=16)=>s==='active'?spinner():icon(({paused:'CirclePause',done:'CircleCheck',queued:'Clock',pending:'CircleAlert'})[s],z,s)
let liveIndex=0
const liveJobs=[
 [['图片压缩与缓存','active','上传','正在对比不同尺寸的预览清晰度。'],['粘贴与拖入','active','交互','正在验证拖入多张图片后的显示顺序。'],['端到端回归','queued','测试','等待前两项完成后开始。'],['多图排列','done','界面','已完成多图横向排列。'],['附件读取','done','数据','已接入附件引用。'],['预览交互','done','交互','已完成缩放与切换。']],
 [['扫码引导文案','active','手机端','正在调整说明与错误恢复入口。'],['配对页适配','done','布局','已完成小屏幕排版。'],['连接状态检查','done','配对','已确认与电脑的连接状态。']]
]
const delegateJobs=[['检查打包配置','done','my-relay','已检查构建配置，未发现缺失项。']]
function getJobs(){const p=page==='child'?childOrigin:page;return p==='running'?liveJobs[liveIndex]:p==='delegate'?delegateJobs:jobs}
function isExt(){return page==='summary'||(page==='child'&&childOrigin==='summary')}
function runOverview(){
 return `<article class="read brief"><div class="meta">${icon('SquareTerminal',15)} 外部主会话 <i>·</i> CLI <i>·</i> ${icon('Folder',15)} Clef  <i>·</i> Run 11</div>
 <h1>已完成 10 项，另有 3 项中断</h1>
 <div class="bar">${jobs.slice().reverse().map(j=>`<i class="${j[1]}"></i>`).join('')}</div>
 <div class="legend"><span>${dot('green')}已完成</span><span>${dot('warm')}已中断</span><span>本批运行中 0</span>${line}<span>10 / 13　·　77%</span></div>
 <section class="report"><h2>本批进展</h2>
 <ul><li><b>会话与导航</b>　主会话、子会话、首页总览和新聊天已完成。</li><li><b>协作与设置</b>　已接入审批合并、设置引导和状态面板。</li><li><b>集成与复验</b>　已完成界面集成、数据复验及待合并问题修复。</li></ul>
 <h2>还需要处理</h2>
 <p>建议先继续处理窗口外壳与会话树，再检查对话页和设置页在不同窗口宽度下的布局。</p>
 <div class="actions">${btn('interrupted',icon('CirclePause',16)+'查看中断项','primary')}${btn('pane:changes',icon('GitCompareArrows',16)+'查看变更','secondary')}</div></section>
 <div class="folds">${btn('deliveries',icon('Layers',16)+'交付记录'+line+'<span>10 项</span>'+icon(expanded?'ChevronDown':'ChevronRight',15),'fold')}
 ${expanded?'<div class="subresult">'+jobs.slice(3).map((j,i)=>btn('job:'+(i+3),stateIcon('done',14)+j[0]+line+icon('ChevronRight',14),'result')).join('')+'</div>':''}
 ${btn('metrics',icon('ChartNoAxesColumn',16)+'本批用量与耗时'+line+icon(detail?'ChevronDown':'ChevronRight',15),'fold')}
 ${detail?'<p class="meta">累计用量 188.1M tokens　·　持续时间 2 小时 6 分 47 秒</p>':''}</div>
 </article>`
}
const tools=(copy='已复制示例回复')=>`<div class="invtools">${ib('msg:'+copy,'Copy','复制',15)}${ib('msg:已标记有帮助','ThumbsUp','有帮助',15)}${ib('msg:已标记需要改进','ThumbsDown','需要改进',15)}${ib('info','Ellipsis','更多',16)}</div>`
const user=(body,attachments='')=>`<div class="user">${attachments}<div class="bubble">${body}</div></div>`
const duration=label=>btn('step',label+icon(step?'ChevronDown':'ChevronRight',14),'micro')+(step&&!['child','chat'].includes(page)?'<p class="meta">执行端　Codex　·　'+model+'</p>':'')
const handoff=()=>`<div class="inlinejob">${btn('job:0',stateIcon('done')+'检查打包配置'+line+'<small>my-relay · 已完成</small>'+icon('ChevronRight',15),'linkjob')}</div>`
function chat(){
 return `<article class="read chat">${user('写入 acceptance.txt，内容为 OK（仅两个字节），并核对结果。')}
 <section class="answer">${duration('用时 10 秒')}<p>我会写入 <code>OK</code>，并核对文件恰好为两个字节。</p>
 ${btn('step',icon('SquareTerminal',15)+'执行了 1 项操作'+icon(step?'ChevronDown':'ChevronRight',14),'micro operation')}
 ${step?'<pre class="cmd"><b>写入文件</b>　acceptance.txt\n<span>内容　OK　　　　大小　2 字节</span></pre>':''}
 <p>已写入 <strong>acceptance.txt</strong>，内容为 <code>OK</code>，共 2 个字节。</p>
 ${btn('first',icon('FileCode2',16)+'acceptance.txt <strong class="positive">+1</strong>'+icon('ChevronRight',14),'filelink')}</section>
 ${user('刚才写了什么？只回复文件名和内容。')}
 <section class="answer last"><p>acceptance.txt<br>OK</p>${tools()}</section></article>`
}
function childView(){
 const [name,state,category,note]=getJobs()[selected]
 const main=childOrigin==='summary',managed=childOrigin==='delegate'
 return `<article class="read chat childview"><div class="meta">${stateIcon(state)}${names[state]} <i>·</i> ${managed?'my-relay':'Codex'} <i>·</i> ${main?'Run 11':managed?'Run 01':'Run 12'} ${line}${ib('info','Ellipsis','查看详情')}</div>
 ${user(managed?'检查移动端打包配置，只报告缺失项。':(main&&selected===0?'请调整窗口外壳和会话树。左侧只展示运行中的会话，具体的子会话放到右侧。':'请处理「'+name+'」，完成后说明结果。'))}
 <section class="answer">${duration(state==='active'?'正在处理':main&&selected===0?'用时 15 秒':'查看过程')}
 <p>${main&&selected===0?'我先核对主窗口的布局、会话树的层级，以及侧栏展开时的状态更新。':'我会先核对'+category+'相关的实现和已有记录。'}</p>
 ${btn('step',icon('SquareTerminal',15)+'查看执行记录'+icon(step?'ChevronDown':'ChevronRight',14),'micro operation')}
 ${step?'<pre class="cmd">已读取项目结构和关联模块。\n<span>正在整理检查结果…</span></pre>':''}
 ${state==='paused'?`<div class="pausednote">${stateIcon(state,18)}<div><strong>任务已中断</strong><p>${note}暂无可核实的中断原因。</p>${btn('msg:此处仅预览继续任务的入口','继续此任务','secondary')}</div></div>`:`<p>${note}</p>${tools()}`}
 </section></article>`
}
function moreChats(){
 if(page==='sent')return `<article class="read chat sentchat">${user('看这两张图，哪些信息可以再精简？','<div class="sentpics">'+pictures.map((id,i)=>btn('view:'+i,'<img src="'+imageURL(id)+'" alt="'+scenes[id][1]+'">','sentpic')).join('')+'</div>')}
 <section class="answer">${duration('用时 8 秒')}<p>建议只保留一个会话标题，把模型和工作区信息收进详情。</p>
 <p><b>第一张图</b>的中间区域保留进度和待处理事项，右侧列子会话。<br><b>第二张图</b>按问答顺序阅读，执行过程可以按需展开。</p>${tools()}</section></article>`
 if(page==='clarify')return `<article class="read chat">${user('调用 @my-relay 子会话检查打包配置，只报告缺失项。')}
 <section class="answer"><p>没有找到名为 <code>my-relay</code> 的可用执行端。任务尚未派发。</p>
 <div class="targetbox"><h3>选择执行端</h3>${['Codex','Claude'].map(s=>btn('target:'+s,icon(s==='Codex'?'SquareTerminal':'Sparkle',17)+s+line+icon(s===targetChoice?'CircleCheck':'Circle',17,s===targetChoice?'accent':''),'option')).join('')}<hr><div class="actions">${btn('go:new','取消','secondary')}${btn('msg:'+(targetChoice?'已选择 '+targetChoice+'，设计稿不会实际派发':'请先选择执行端'),'确认派发',targetChoice?'primary':'primary inactive')}</div></div></section></article>`

 if(page==='native')return `<article class="read chat">${user('你能为我做什么？')}<section class="answer"><p>我可以帮你检查代码、排查报错，也可以按已经确认的方案实现功能。</p><p>你可以直接描述任务，例如「审查当前 Git 未提交的改动」。</p></section>
 ${user('调用@my-relay 子会话问hi')}<section class="answer">${duration('用时 12 秒')}
 <p>执行端的原生代理 <code>my-relay</code> 已回复。</p>
 ${btn('pane:agents',icon('GitFork',16)+'原生代理 · my-relay'+icon('ChevronRight',14),'micro operation')}
 <p>Hi! What can I help you with?</p>${tools()}</section></article>`
 if(page==='delegate')return `<article class="read chat">${user('帮我核对移动端构建前的准备工作。')}<section class="answer"><p>可以先检查打包配置，再确认签名和版本信息。你希望从哪一项开始？</p></section>
 ${user('调用 @my-relay 子会话检查打包配置，只报告缺失项。')}<section class="answer">${duration('用时 12 秒')}<p>已派发给 <strong>my-relay</strong>，检查结果已回传。</p>${handoff()}<p>打包配置齐全，未发现缺失项。</p>${tools()}</section></article>`
 const a=liveIndex===0
 return `<article class="read chat">${user(a?'优化图片上传体验，支持多图预览、粘贴和拖入。':'整理手机扫码配对的流程，尤其是小屏幕的提示。')}
 <section class="answer">${duration(a?'已用时 12 分钟':'已用时 4 分钟')}<p>${a?'多图排列、附件读取和大图预览已经完成。接下来会检查预览清晰度与拖入顺序。':'小屏布局与连接状态已经检查完，正在调整扫码提示。'}</p>
 ${btn('pane:children',spinner()+(a?'3 / 6 项已完成，2 项运行中':'2 / 3 项已完成，1 项运行中')+icon('ChevronRight',14),'micro operation')}
 <p>${a?'等两项检查都结束后，再运行端到端回归测试。':'手机系统相机与其他扫码入口将分别显示对应的下一步。'}</p><div class="typing">${spinner()}${a?'正在比较图片清晰度…':'正在整理扫码提示…'}</div></section></article>`
}
const historyList=[
 ['今天','按 v2 设计重建桌面版','Clef','CLI','14:18','summary'],
 ['','你能为我做什么','临时会话','Codex','14:07','native'],
 ['','写入并检查 acceptance.txt','Clef','Codex','13:56','chat'],
 ['','检查移动端打包配置','Clef','my-relay','13:24','delegate'],
 ['昨天','验证多图上传与拖入','Clef','Codex','23:42','running'],
 ['','调整任务依赖关系','goRun','Claude','19:04','summary'],
 ['','整理移动端配对流程','Clef','Codex','17:20','running'],
 ['','排查构建失败的原因','rhino3d','Claude','16:12','child']
]
function historyView(){
 return `<article class="read listpage"><label class="searchfield">${icon('Search',17)}<input id="historysearch" placeholder="搜索会话、项目或执行端" autocomplete="off"><kbd>⌘ K</kbd></label>
 <div id="results">${historyRows('')}</div></article>`
}
function historyRows(q){
 let group=''
 return historyList.map(([day,title,pr,who,time,id],i)=>{
 if(day)group=day
 if(![title,who,pr].join(' ').toLowerCase().includes(q.toLowerCase()))return ''
 const h=group?'<h4>'+group+'</h4>':'';group=''
 return h+btn('record:'+i,icon(i===0?'Layers':'MessageSquare',17)+`<div><strong>${title}</strong><small>${pr}　·　${who}</small></div>${line}<time>${time}</time>`,'historyrow')
 }).join('')||'<div class="empty">没有匹配的会话</div>'
}
const access=[['Hand','请求批准','需要审批的操作都由你决定'],['ShieldCheck','帮我批准','仅自动批准明确允许的低风险操作'],['ShieldAlert','完全访问权限','允许访问互联网和本机文件']]
const effort=['低','中','高','极高','最高']
const projects=[['Clef','~/Projects/Clef'],['goRun','~/Projects/goRun'],['rhino3d','~/Projects/rhino3d'],['website','~/Studio/website','Studio'],['website','~/Personal/website','Personal']]
let projectIdx=0,needIndex=-1
function projectRows(q=''){
 return projects.map(([name,path,parent],i)=>[name,path].join(' ').toLowerCase().includes(q.toLowerCase())?btn('project:'+i,icon('Folder',16)+name+(parent?'<small>'+parent+'</small>':'')+line+(projectIdx===i?icon('Check',16,'accent'):''),'option '+(projectIdx===i?'chosen':''),path):'').join('')||'<div class="empty">没有找到工作区</div>'
}
function projectPop(){
 return `<div class="pop projectpop"><label class="popsearch">${icon('Search',16)}<input id="projsearch" placeholder="搜索工作区" autocomplete="off"></label>
 <h5>最近使用</h5><div id="matches">${projectRows()}</div><hr>
 ${btn('sampledir',icon('FolderPlus',16)+'选择文件夹…','option')}${btn('manual',icon('Terminal',16)+'手动输入路径','option')}
 ${manual?'<form id="dir"><input placeholder="输入示例路径，回车确认"></form>':''}
 ${btn('project:-1',icon('SquareDashedMousePointer',16)+'临时工作区'+line+(projectIdx===-1?icon('Check',16,'accent'):''),'option')}</div>`
}
function accessPop(){
 return `<div class="pop accesspop"><h5>如何批准 Clef 的操作？${line}${btn('help','了解更多','learn')}</h5>
 ${access.map(([ic,label,desc],i)=>btn('permit:'+i,icon(ic,18)+`<div>${label}<small>${desc}</small></div>`+line+(permission===i?icon('Check',17):''),'option pro '+(i===2?'risk':'')+(permission===i?' selected':''))).join('')}</div>`
}
function modelPop(){
 let max=model.includes('Astra')?4:3
 return `<div class="pop modelpop"><div class="modelhead">${ib('fast','Zap','快速模式',17,fast?'bluebg':'')}<div><strong>${fast?'快速 · ':''}${effort[intensity]}</strong>
 ${btn('choosemodel',model+icon(menuModel?'ChevronUp':'ChevronRight',13),'modelname')}</div>${ib('reset','RotateCcw','恢复默认',16)}</div>
 ${menuModel?'<hr>'+['GPT-6.3 Astra','GPT-6.2 Sol'].map((m,i)=>btn('model:'+i,m+line+(m===model?icon('Check',15):''),'option')).join(''):`<div class="slider" style="--v:${intensity/max*100}%"><div>${effort.slice(0,max+1).map(()=>'<i></i>').join('')}</div><input type="range" aria-label="思考强度" min="0" max="${max}" value="${intensity}" step="1" id="range"></div>`}
 </div>`
}
function attachmentBar(){
 return pictures.length&&page!=='sent'?`<div class="previews">${pictures.map((id,i)=>`<div class="thumbnail">${btn('view:'+i,'<img src="'+imageURL(id)+'" alt="'+scenes[id][1]+'">','picbutton','预览 '+scenes[id][1])}${ib('remove:'+i,'X','移除第 '+(i+1)+' 张图片',12,'remove')}</div>`).join('')}</div>`:''
}
function composer(){
 const fresh=page==='new',busy=page==='running'
 const p=permission===2?'完全访问':access[permission][1]
 return `<div class="composeZone">
 ${fresh?`<div class="shelf">${btn('device',icon('Laptop',16)+'此计算机','tooltext')}<div class="anchor">
 ${btn('pop:project',icon('Folder',16)+safe(project)+icon('ChevronDown',12),'tooltext '+(pop==='project'?'pressed':''))}${pop==='project'?projectPop():''}</div>
 <div class="anchor">${ib('pop:more','Ellipsis','更多选项',16)}${pop==='more'?'<div class="pop basic">'+go('history',icon('History')+'打开历史会话','option')+go('settings',icon('SlidersHorizontal')+'默认设置','option')+'</div>':''}</div></div>`:''}
 <div class="composer">${attachmentBar()}
 <textarea aria-label="消息" placeholder="${fresh?'随心输入':'追加指令，@ 引用文件或会话…'}" rows="1" id="message">${safe(draft)}</textarea>
 <div class="toolbar"><div class="anchor">${ib('pop:add','Plus','添加附件',21)}
 ${pop==='add'?'<div class="pop basic">'+btn('pics',icon('Image')+'添加示例图片','option')+btn('files',icon('Paperclip')+'选择项目文件','option')+'</div>':''}</div>
 <div class="anchor">${btn('pop:access',p,'tooltext '+(permission===2?'risk ':'')+(pop==='access'?'pressed':''))}${pop==='access'?accessPop():''}</div>${line}
 ${(!fresh||pictures.length)?`<div class="anchor ctx ${pop==='context'?'force':''}">${btn('pop:context','<i class="ctxring"></i>','ib','查看上下文用量')}<div class="ctxtip">上下文窗口<br>已用 67%<strong>已用 172k，共 258k 标记</strong></div></div>`:''}
 <div class="anchor">${btn('pop:model',model+` <span>${effort[intensity]}</span>`,'tooltext modelbtn '+(pop==='model'?'pressed':''))}${pop==='model'?modelPop():''}</div>
 ${ib('msg:此处仅展示听写入口','Mic','听写',18,'dictate')}
 ${btn('send',busy?'<i class="stop"></i>':icon('ArrowUp',19),'send '+(busy?'busy':''),busy?'停止':'发送')}</div></div></div>`
}
const fileRow=(name,plus=0)=>btn('showFile',icon('FileCode2',16)+name+line+(plus?'<em class="positive">+'+plus+'</em>':'')+icon('ChevronRight',14),'fileRow')
function children(){
 const p=page==='child'?childOrigin:page, data=getJobs()
 const groups=['paused','active','queued','done'].filter(type=>data.some(j=>j[1]===type))
 return `<div class="runpicker">${p==='delegate'?'<b>本次派发</b>':btn('runs',`Run ${p==='running'?'12':'11'} ${icon('ChevronDown',13)}`,'rundrop')}${line}<span>${data.length} 个子会话</span></div>
 ${groups.map(type=>{
 const count=data.filter(j=>j[1]===type).length
 const visible=type==='done'&&p==='summary'?doneOpen:type==='paused'?tasksOpen:!hiddenGroups.has(type)
 return `<section class="jobgroup">${btn('group:'+type,icon(visible?'ChevronDown':'ChevronRight',13)+names[type]+' <span>'+count+'</span>','subhead')}
 ${visible?data.map(([name,st],i)=>type!==st?'':btn('job:'+i,stateIcon(st,16)+'<span>'+name+'</span>'+line+icon('ChevronRight',13,'rowarrow'),'job '+(page==='child'&&selected===i?'picked':''))).join(''):''}</section>`
 }).join('')}
 ${p==='delegate'?'<p class="sidehint">由 Clef 派发，已将结果回传至当前对话。</p>':''}`
}
function changes(){
 if(page!=='chat')return `<div class="sideblock"><h3>当前批次</h3><p>已按任务汇总本批涉及的文件。</p></div>${['session.tsx','master.tsx','tree.tsx','panel.tsx','task.tsx','chat.css'].map((file,i)=>fileRow(file,[12,24,9,2,4,15][i])).join('')}`
 return `<div class="switch">${btn('scope:all','本会话',scope==='all'?'chosen':'')}${btn('scope:turn','本轮',scope==='turn'?'chosen':'')}</div>
 ${scope==='all'||focusTurn?`<section class="sideblock"><h3>${focusTurn?'第 1 轮':'本会话涉及 1 个文件'}</h3><p>${focusTurn?'写入文件 · 约 10 秒':'第 1 轮写入，最近一轮无新增改动。'}</p></section>
 <div class="diffblock"><b>${icon('FileCode2',15)} acceptance.txt${line}<span class="positive">+1</span></b><div><span>1</span>　+　OK</div></div>
 <div class="pairs"><div>文件大小 ${line}<b>2 字节</b></div><div>提交状态 ${line}<b>已提交</b></div><div>自动验证 ${line}<b>未运行</b></div></div>
 ${focusTurn?btn('scope:turn','查看最新一轮'+icon('ArrowRight',14),'softlink'):''}`:
 `<div class="emptyblock">${icon('FileDiff',27)}<h3>本轮没有文件变更</h3><p>第 2 轮仅回复了文件名和内容。</p>${btn('first','查看第 1 轮改动','softlink')}</div>`}`
}
function sidepanel(){
 if(!pane)return ''
 const ctx=page==='native'?'agents':(['summary','child','delegate','running'].includes(page)?'children':'info')
 const tabs=[[ctx,({agents:'原生代理',children:'子会话',info:'详情'})[ctx]],['changes','变更'],['files','文件']]
 let body=pane==='children'?children():pane==='changes'?changes():pane==='files'?
 `<div class="sideblock"><h3>${icon('Folder',16)} ${safe(project)}</h3></div>${['apps','docs','packages','scripts'].map(m=>btn('folder:'+m,icon('ChevronRight',13)+icon('Folder',16)+m,'fileRow')).join('')}${fileRow('README.md')+fileRow('package.json')}`:
 pane==='agents'?`<div class="sideblock"><h3>执行端原生代理</h3><p>由 Codex 管理，Clef 仅可查看。</p></div>
 <div class="agent">${icon('GitFork',18)}<b>my-relay</b>${line}${stateIcon('done')} 已完成</div>
 <div class="nativebox">${btn('call',icon('SquareTerminal',15)+'执行详情'+line+icon(callInfo?'ChevronDown':'ChevronRight',14),'fold')}<p>${callInfo?'协作调用已结束。对应线程为 my-relay，工具调用不单独计数。':'1 次工具调用，1 个原生代理'}</p></div>`:
 `<div class="sideblock"><h3>会话详情</h3></div><div class="pairs"><div>执行端${line}<b>Codex</b></div><div>模型${line}<b>${model}</b></div><div>工作区${line}<b>${safe(project)}</b></div></div>`
 return `<aside class="panel"><div class="tabbar">${tabs.map(([id,label])=>btn('pane:'+id,label,'tab '+(id===pane?'current':''))).join('')}${line}${ib('right','X','关闭面板',16)}</div>
 <div class="panelbody">${body}</div>
 ${pane==='children'?`<div class="panelfoot">${btn('dependency',icon('Waypoints',16)+'依赖关系'+line+icon('ChevronRight',14),'panelrow')}${btn('about',icon('Info',16)+'批次信息'+line+icon('ChevronRight',14),'panelrow')}</div>`:''}</aside>`
}
function terminal(){
 return `<div class="terminal"><div class="termtabs">${terminalTabs.map(i=>`<div class="termtab ${i===term?'cur':''}">${btn('term:'+i,icon('Terminal',16)+'bash '+i,'termname')}${ib('closeTerm:'+i,'X','关闭',13)}<div class="termTip">~/Projects/Clef　·　PID ${75075+i}</div></div>`).join('')}${ib('plusTerm','Plus','新建终端',17)}</div><pre><span class="positive">pleidy@MacBook</span> <span class="folder">Clef</span> % <i></i></pre></div>`
}
function settings(){
 return `<article class="read settings"><h1>模型与权限</h1><p>新聊天使用以下默认设置。</p>
 ${[['执行端','Codex'],['默认模型',model],['思考强度',effort[intensity]]].map(([k,v],i)=>`<div class="setting">${k}${line}${btn(i?'pop:model':'device',v+icon('ChevronDown',14),'selection')}</div>`).join('')}
 <div class="setting">审批方式${line}<div class="anchor">${btn('pop:settings',access[permission][1]+icon('ChevronDown',14),'selection '+(permission===2?'risk':''))}${pop==='settings'?accessPop():pop==='model'?modelPop():''}</div></div>
 <div class="hint">${icon('Lock',15)}<span>已有会话保留原权限。受父会话或执行端限制时，无法提升访问权限。</span></div></article>`
}
function needs(){
 return `<article class="read listpage"><div class="meta">待处理　2</div>
 ${['允许在项目中更新依赖？','合并前需要处理文件冲突'].map((v,i)=>`<div class="need">${btn('need:'+i,icon(i?'GitMerge':'ShieldQuestion',20)+`<div>${v}<small>${i?'goRun · 合并检查':'Clef · 依赖更新'}</small></div>`+line+icon(needIndex===i?'ChevronDown':'ChevronRight',16),'needrow')}${i===needIndex?`<div class="needtext"><p>${i?'两个分支均修改了配置文件，请先查看差异。':'此操作会变更项目中的依赖清单与锁文件。'}</p>${btn('msg:此处仅演示操作入口',i?'查看差异':'仅允许这一次','primary')} ${btn('need:-1','稍后处理','secondary')}</div>`:''}</div>`).join('')}</article>`
}
function home(){return `<div class="welcome">${logo(48)}<h1>你想${projectIdx>=0?'在'+btn('pop:project',safe(project),'projlink'):''}构建什么？</h1></div>`}
function dialogContents(){
 if(!pop)return ''
 const items={
 runs:['切换批次',go('running','Run 12　·　'+runningTasks[liveIndex]+line+spinner(),'option')+go('summary','Run 11　·　按 v2 设计重建桌面版'+line+'10/13','option')],
 device:['执行位置',btn('close',icon('Laptop')+'此计算机'+line+icon('Check'),'option')],
 about:['批次信息',`<p>${isExt()?'Run 11　·　外部 CLI 主会话':'由 Clef 管理的会话'}</p><p>${getJobs().length} 个子会话　·　${getJobs().filter(j=>j[1]==='done').length} 个已完成</p><p>工作区　${safe(project)}</p>`],
 dependency:['依赖关系',getJobs().map((j,i)=>'<p>'+j[0]+'<span>'+(j[1]==='queued'?'等待前两项完成':'无前置依赖')+'</span></p>').join('')],
 confirm:['切换到完全访问权限？','<p>此设置允许访问互联网和本机文件。</p><div class="actions">'+btn('close','取消','secondary')+btn('allow','确认切换','primary')+'</div>'],
 help:['审批方式说明','<p>请求批准时，审批请求由你决定。帮我批准只代为处理明确允许的低风险操作。完全访问权限适用于你信任的工作区。</p>'],
 info:['会话操作',go('history',icon('History')+'历史会话','option')+go('settings',icon('Settings')+'模型与权限','option')],
 preview:['发送预览','<p>'+safe(draft||'已选择示例图片')+'</p><p>评审稿只展示界面，消息不会发送。</p>'],
 sampledir:['选择示例文件夹',projectRows()],
 fileInfo:['文件详情','<p>这里可查看所选文件的差异、提交与验证记录。</p>']
 }
 if(!items[pop])return ''
 const [title,body]=items[pop]
 return `<div class="scrim" data-act="close"><div class="sheet" data-act="inside"><h3>${title}${line}${ib('close','X','关闭',16)}</h3>${body}</div></div>`
}
function viewer(){
 if(overlay<0)return ''
 return `<div class="viewer" data-act="exitImage"><header>${scenes[pictures[overlay]][1]}.png <span>${overlay+1} / ${pictures.length}</span>${line}${ib('zoomOut','ZoomOut','缩小',18)}${btn('fit',scale===1?'适应窗口':Math.round(scale*100)+'%','tooltext')}${ib('zoomIn','ZoomIn','放大',18)}${ib('exitImage','X','关闭预览',20)}</header>
 ${ib('imgPrev','ChevronLeft','上一张',23,'imgPrev')}<div class="imageframe"><img data-act="zoomIn" style="width:${scale*100}%;max-height:${scale===1?'100%':'none'}" src="${imageURL(pictures[overlay])}" alt="放大预览"></div>${ib('imgNext','ChevronRight','下一张',23,'imgNext')}
 <div class="film">${pictures.map((id,i)=>btn('view:'+i,'<img src="'+imageURL(id)+'" alt="'+scenes[id][1]+'">',i===overlay?'chosen':'')).join('')}</div></div>`
}
function draw(keep=false){
 const top=keep?$('.scroller')?.scrollTop:0,right=keep?$('.panelbody')?.scrollTop:0
 const content=({summary:runOverview,chat,child:childView,new:home,history:historyView,settings,needs,terminal})[page]||moreChats
 const bottom=page==='summary'?`<div class="external">${icon('SquareTerminal',16)}由外部终端发起，请回到原终端继续对话或派发。</div>`:['terminal','settings','history','needs'].includes(page)?'':composer()
 app.innerHTML=`${hideNav||isSmall()&&pane?'':sidebar()}<div class="surface ${hideNav?'noside':''}">${titlebar()}
 <section class="body"><div class="maincol"><div class="scroller ${page==='new'?'landing':''}">${content()}</div>${bottom}</div>${sidepanel()}</section></div>${dialogContents()}${viewer()}`
 if(top)$('.scroller').scrollTop=top
 if(right&&$('.panelbody'))$('.panelbody').scrollTop=right
 review();layout()
 if($('.projectpop')&&$('.welcome')){
 const fit=$('.projectpop').getBoundingClientRect().top-$('.welcome').getBoundingClientRect().bottom
 if(fit<14) $('.welcome').style.transform='translateY(-'+(14-fit)/($('#app').getBoundingClientRect().width/$('#app').offsetWidth)+'px)'
 }
 if($('.projectpop')&&$('.welcome').getBoundingClientRect().top < $('.titlebar').getBoundingClientRect().bottom) $('.welcome').style.visibility='hidden'
 if(pop==='project'&&!manual)$('#projsearch')?.focus({preventScroll:true})
 if(pop==='model'&&$('#range'))$('#range').oninput=e=>{
 intensity=Number(e.target.value);$('.modelhead strong').textContent=(fast?'快速 · ':'')+effort[intensity]
 $('.slider').style.setProperty('--v',intensity/Number(e.target.max)*100+'%');$('.modelbtn span').textContent=effort[intensity]
 }
 if($('#historysearch'))$('#historysearch').oninput=e=>$('#results').innerHTML=historyRows(e.target.value)
 if($('#projsearch'))$('#projsearch').oninput=e=>$('#matches').innerHTML=projectRows(e.target.value)
 if($('#message'))$('#message').oninput=e=>draft=e.target.value
 if($('#dir')){$('#dir input').focus();$('#dir').onsubmit=e=>{e.preventDefault();const name=$('#dir input').value.split('/').filter(Boolean).pop();if(name){project=name.slice(0,30);projectIdx=-2;pop='';draw(true)}}}

}
function say(txt){
 $('#toast')?.remove();const n=document.createElement('div');n.id='toast';n.textContent=txt;app.append(n);clearTimeout(toastTimer);toastTimer=setTimeout(()=>n.remove(),2200)
}
function more(idx){start(shots[(shots.findIndex(s=>s[0]===active)+idx+total)%total][0])}
function panelIndex(){
 const d=$('#lightbox')
 d.className='index'
 d.innerHTML=`<header>画面目录${line}${ib('closeReview','X','关闭')}</header><div class="catalog">${[...new Set(shots.map(s=>s[2]))].map(group=>`<section><h4>${group}</h4>${shots.map((s,i)=>s[2]===group?btn('go:'+s[0],'<small>'+String(i+1).padStart(2,'0')+'</small>'+s[1]+line+(s[0]===active?icon('Check',15):''),'option '+(s[0]===active?'sel':'')):'').join('')}</section>`).join('')}</div>`
 d.showModal()
}
function compare(n=scenes[active][5]||1){
 const d=$('#lightbox');d.className='compare'
 d.innerHTML=`<header>本轮原图${line}${Object.keys(original).map(i=>btn('ref:'+i,'图 '+i,Number(i)===n?'sel':'')).join('')}${line}${ib('closeReview','X','返回设计稿')}</header><div class="refbox"><img data-act="refzoom" src="${original[n]}" alt="图 ${n}"></div>`
 d.showModal()
}
function act(action){
 const [k,v]=action.split(':')
 const num=Number(v)

 if(pop&&k!=='inside'&&['pane','files','right','left'].includes(k))pop=''
 if(k==='inside')return
 if(k==='refzoom')return $('.refbox').classList.toggle('large')
 if(k==='ref')return compare(num)
 if($('#lightbox').open)$('#lightbox').close()
 switch(k){
 case 'go':return start(v)
 case 'index':return panelIndex()
 case 'prev':return more(-1)
 case 'next':return more(1)
 case 'theme':dark=!dark;break
 case 'narrow':narrow=!narrow;doneOpen=!narrow;break
 case 'fullscreen':full=!full;break
 case 'natural':natural=!natural;break
 case 'compare':return compare()
 case 'closeReview':return
 case 'back':if(page==='child')return start(childOrigin);if(prev.length){forward.push(active);return start(prev.pop(),false)}return start('history')
 case 'forward':if(forward.length){prev.push(active);return start(forward.pop(),false)}return
 case 'left':if(isSmall()&&pane){pane='';hideNav=false}else hideNav=!hideNav;break
 case 'toggleLive':navHistory=!navHistory;break
 case 'search':start('history');return $('#historysearch').focus()
 case 'live':liveIndex=num;return start('running')
 case 'record':if(num===6)liveIndex=1;if(num===4)liveIndex=0;return start(historyList[num][5])
 case 'job':selected=num;if(num>=3)doneOpen=true;return start('child',true,true)
 case 'group':if(v==='done'&&isExt())doneOpen=!doneOpen;else if(v==='paused')tasksOpen=!tasksOpen;else if(hiddenGroups.has(v))hiddenGroups.delete(v);else hiddenGroups.add(v);break
 case 'interrupted':pane='children';tasksOpen=true;draw();$('.jobgroup')?.classList.add('highlight');return
 case 'pane':pane=v;break
 case 'right':pane=pane?'':(['summary','child','delegate','running'].includes(page)?'children':page==='native'?'agents':'changes');break
 case 'files':pane=pane==='files'?'':'files';pop='';break
 case 'deliveries':expanded=!expanded;break
 case 'call':callInfo=!callInfo;break
 case 'metrics':detail=!detail;break
 case 'step':step=!step;break
 case 'first':pane='changes';scope='turn';focusTurn=true;break
 case 'scope':scope=v;focusTurn=false;break
 case 'need':needIndex=num;break
 case 'pop':pop=pop===v?'':v;manual=false;menuModel=false;break
 case 'manual':manual=!manual;break
 case 'project':projectIdx=num;project=projects[num]?.[0]||'临时工作区';pop='';break
 case 'choosemodel':menuModel=!menuModel;break
 case 'model':model=num?'GPT-6.2 Sol':'GPT-6.3 Astra';menuModel=false;intensity=Math.min(num?3:4,intensity);break
 case 'reset':intensity=3;fast=false;break
 case 'fast':fast=!fast;break
 case 'permit':if(num===2&&permission!==2){pop='confirm';break}permission=num;pop='';break
 case 'allow':permission=2;pop='';break
 case 'msg':return say(v)
 case 'send':if(page==='running')return say('设计稿不会停止实际任务');if(!draft.trim()&&!pictures.length)return $('#message').focus();pop='preview';break
 case 'pics':pictures=[...sample];pop='';break
 case 'remove':pictures.splice(num,1);break
 case 'view':overlay=num;scale=1;pop='';break
 case 'exitImage':overlay=-1;break
 case 'target':targetChoice=v;break
 case 'imgPrev':case 'imgNext':overlay=(overlay+(k==='imgPrev'?-1:1)+pictures.length)%pictures.length;scale=1;break
 case 'fit':scale=1;break
 case 'zoomIn':scale=Math.min(3,scale+.5);break
 case 'zoomOut':scale=Math.max(1,scale-.5);break
 case 'term':term=num;break
 case 'plusTerm':term=Math.max(...terminalTabs)+1;terminalTabs.push(term);break
 case 'closeTerm':if(terminalTabs.length===1)return start('new');terminalTabs=terminalTabs.filter(i=>i!==num);if(term===num)term=terminalTabs[0];break
 case 'folder':return say('已选择 '+v+' 目录')
 case 'showFile':pop=page==='chat'?'':'fileInfo';break
 case 'close':pop='';break
 default:pop=k
 }
 draw(true)
}
document.addEventListener('click',e=>{
 const a=e.target.closest('[data-act]')
 if(e.target===$('#lightbox'))return $('#lightbox').close()
 if(e.target.closest('.pop')&&!a)return
 if(a)return act(a.dataset.act)
 if(pop&&!e.target.closest('.pop')){pop='';if(e.target.id==='message'){$('.pop')?.remove();$('.ctx')?.classList.remove('force');return}draw(true)}
})
document.addEventListener('keydown',e=>{
 if($('#lightbox').open)return
 if(e.key==='Escape'){if(overlay>=0)act('exitImage');else if(pop)act('close');else if(full)act('fullscreen');else if(pane&&isSmall())act('right');return}
 if(e.target.id==='projsearch'&&e.key==='ArrowDown'){$('#matches button')?.focus();e.preventDefault();return}
 if(e.target.closest('.pop') && ['ArrowDown','ArrowUp'].includes(e.key)){const ns=[...e.target.closest('.pop').querySelectorAll('button,input')];ns[(ns.indexOf(e.target)+(e.key==='ArrowDown'?1:-1)+ns.length)%ns.length]?.focus();e.preventDefault();return}
 if(e.target.matches('input,textarea')){if(e.key==='Enter'&&e.target.id==='projsearch')$('#matches button')?.click();if(e.target.id!=='projsearch'||e.target.value||!['ArrowLeft','ArrowRight'].includes(e.key))return}
 if(e.key==='ArrowLeft'||e.key==='ArrowRight')act(overlay>=0?(e.key==='ArrowLeft'?'imgPrev':'imgNext'):(e.key==='ArrowLeft'?'prev':'next'))
})
window.addEventListener('resize',layout)
window.addEventListener('hashchange',()=>start(location.hash.slice(1)))
start(params.get('scene')||location.hash.slice(1)||'summary',false)
