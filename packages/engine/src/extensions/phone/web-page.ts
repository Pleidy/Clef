// No analytics, external assets, bearer material in URLs or HTML injection.
export function page(nonce: string) {
  return `<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Clef · 手机连接</title><style nonce="${nonce}">
:root{font:16px/1.6 system-ui;color-scheme:light dark}body{max-width:38rem;padding:2rem 1.2rem;margin:auto}h1{font-size:24px}p{white-space:pre-wrap;overflow-wrap:anywhere}
button,a,input,select,textarea{font:inherit;box-sizing:border-box;border-radius:14px;padding:10px 14px;border:1px solid #8885;background:transparent;color:inherit;margin-bottom:10px;width:100%;display:block;text-align:left;text-decoration:none}
strong{font-size:34px;letter-spacing:5px}.primary{background:#285dc5;color:white;text-align:center}small{opacity:.7}#status{color:light-dark(#4c5871,#c7d5f6)}button:disabled{opacity:.5}</style>
<h1>Clef</h1><p id="status" role="status">准备连接…</p><main></main>
<script nonce="${nonce}">
const root=document.querySelector('main'), statusEl=document.querySelector('#status'), link=location.href, ref=location.hash.slice(1)
history.replaceState(null,'','/')
let timer, selected, sending=false, operation
function element(tag,text,action){const el=document.createElement(tag);el.textContent=text;root.append(el);if(action)el.onclick=async()=>{el.disabled=true;try{await action()}catch(e){statusEl.textContent=e.message}finally{el.disabled=false}};return el}
async function post(action,body={}){const res=await fetch('/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Clef':'web'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)}).catch(()=>{throw Error('未收到电脑响应。请检查同一局域网、端口和本地网络权限。')})
if(!res.ok)throw Error('邀请已过期、设备已撤销或操作不可用。请回电脑重新配对。');return res.json()}
function start(){statusEl.textContent='选择连接方式，邀请 2 分钟有效。'
const a=element('a','打开 Clef App');a.href='clef://web#'+encodeURIComponent(link)
element('button','直接用网页版',async()=>{const {code}=await post('begin',{ref});root.replaceChildren();statusEl.textContent='请核对电脑上的六位数字，两端确认后连接。';element('strong',code)
element('button','数字一致，确认连接',async()=>{await post('confirm');root.replaceChildren();statusEl.textContent='等待电脑确认…';poll()}).className='primary'
element('button','取消配对',async()=>{await post('cancel');root.replaceChildren();statusEl.textContent='已取消配对。'})}).className='primary'
element('button','复制地址，在外部浏览器继续',async()=>{await navigator.clipboard.writeText(link);statusEl.textContent='已复制。请在系统浏览器中粘贴，勿分享邀请。'})
element('small','微信等内置浏览器无法打开时，请点右上角菜单，在系统浏览器中打开。也可以改用 Clef App 扫码。')}
async function poll(){try{const r=await post('status');if(r.active)return await list();timer=setTimeout(poll,1200)}catch(e){statusEl.textContent=e.message}}
async function list(){clearTimeout(timer);selected=null;const data=await post('sessions');root.replaceChildren();statusEl.textContent='已连接 · '+(data.readOnly?'只读':'选择会话或开始新聊天')
if(!data.readOnly&&data.profiles.length)element('button','新聊天',()=>chat(null,data)).className='primary'
for(const row of data.rows)element('button',row.title+' · '+row.state,()=>chat(row,data))
element('button','刷新',list);element('button','断开并撤销此设备',async()=>{await post('logout');root.replaceChildren();statusEl.textContent='已断开。'})}
async function chat(row,data){clearTimeout(timer);selected=row;root.replaceChildren();statusEl.textContent=row?.title||'新聊天';element('button','‹ 所有会话',list)
const history=element('section','')
function picker(items){if(!items.length)return;const select=element('select','');items.forEach(({label,id})=>select.add(new Option(label,id)));select.onchange=()=>operation=null;return select}
const project=!row&&picker(data.projects),profile=!row&&picker(data.profiles)
if(!data.readOnly){const input=element('textarea','');input.placeholder='随心输入';input.oninput=()=>operation=null
element('button','发送',async()=>{if(!input.value.trim()||sending)return;sending=true;try{operation??=crypto.randomUUID()
const r=await post('send',{session:row?.session,attempt:row?.attempt,prompt:input.value,projectId:project?.value,profileId:profile?.value,operation})
if(r.stale)throw Error('项目、配置或会话已变化，请刷新后重新选择。');if(!r.ok)throw Error('发送失败，草稿已保留。请刷新会话状态后重试。');input.value='';operation=null;if(!row)return list();await refresh()}finally{sending=false}}).className='primary'}
async function refresh(){clearTimeout(timer);if(!row||selected!==row)return;try{const r=await post('detail',{session:row.session});if(selected!==row)return;if(r.deleted)return list();history.replaceChildren()
for(const turn of r.turns){for(const text of [turn.input,...(turn.steers||[]).map(m=>m.prompt),turn.summary]){if(!text)continue;const p=document.createElement('p');p.textContent=text;history.append(p)}}timer=setTimeout(refresh,3500)}catch(e){statusEl.textContent=e.message;history.replaceChildren()}}
await refresh()}
if(ref)start();else list().catch(e=>statusEl.textContent=e.message)
</script></html>`
}
