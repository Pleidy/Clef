import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import { meterPhase, phaseLabel } from '../metric-sources'
import type { MetricSnapshot } from '../ports'

const markup=`<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
*{box-sizing:border-box} body{display:grid;place-items:center;margin:0;height:100vh;color:#18253b;font:10px -apple-system,sans-serif}
main{position:relative;background:conic-gradient(#16ab99 var(--arc,0deg),#a1abbe66 0);border:4px solid #ffffffb8;padding:4px;
width:94px;height:94px;border-radius:50%;box-shadow:0 3px 10px #0002;-webkit-app-region:drag}
main.glow:before{content:"";position:absolute;inset:-2px;border-radius:50%;pointer-events:none;
box-shadow:0 0 0 2px #1cc2b580,0 0 9px 4px #21c2b5ae}
@keyframes breathe{from{opacity:.48;transform:scale(.98)}to{opacity:1;transform:scale(1.02)}}
@media(prefers-reduced-motion:no-preference){
  main.glow:before{animation:breathe 2.6s ease-in-out infinite alternate}
  main.glow.active:before{animation-duration:1.2s}
}
div{height:100%;border-radius:50%;background:#f9fbffea;display:grid;place-content:center;text-align:center}
b{font:650 23px -apple-system,sans-serif;font-variant-numeric:tabular-nums}small{margin-top:3px;color:#62697b}
button{position:absolute;right:10px;top:8px;opacity:0;cursor:pointer;border:0;background:#e7ebf2;border-radius:50%;width:18px;height:18px;-webkit-app-region:no-drag}
body:hover button{opacity:1}
strong{color:#078c81;font:600 10px -apple-system,sans-serif;letter-spacing:.4px}
@media(prefers-color-scheme:dark){strong{color:#5ce5d6}}
@media(prefers-color-scheme:dark){div{background:#252937f7;color:white}small{color:#c6cbd6}main{border-color:#4c526277}}
</style><main><div><strong>Clef</strong><b>0</b>tok/s<small></small></div></main><button aria-label="Close">×</button>`
export function floating(close:()=>void) {
  let win:BrowserWindow|undefined
  let ready=false,hidden=false
  let latest:[number,string,boolean,boolean,boolean]
  function present(){
    if(!win||!ready||hidden)return
    win.webContents.send('speed',...latest)
    if(!win.isVisible())win.showInactive()
  }
  return (s:MetricSnapshot,en:boolean,hide:boolean)=>{
    hidden=hide
    if(!s.settings.enabled||!s.settings.floating){win?.destroy();win=undefined;return}
    if(hide){win?.hide();return}
    const phase=meterPhase(s)
    latest=[s.rate,phaseLabel(phase,en),s.settings.animate,phase!=='idle',!!s.estimated]
    if(!win){
      ready=false
      // Leave room for existing bottom-corner utilities and use the current display.
      const b=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      const w=win=new BrowserWindow({x:b.x+Math.max(0,b.width-140),y:b.y+Math.max(0,b.height-280),width:116,height:116,
        frame:false,transparent:true,hasShadow:false,resizable:false,alwaysOnTop:true,skipTaskbar:true,show:false,
        webPreferences:{preload:join(import.meta.dirname,'../preload/gauge.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
      w.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true})
      w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
      w.webContents.on('will-navigate',e=>e.preventDefault())
      w.webContents.ipc.on('hideGauge',close)
      w.on('closed',()=>{if(win===w)win=undefined})
      w.webContents.once('did-finish-load',()=>{if(w===win){ready=true;present()}})
      void w.loadURL('data:text/html;charset=UTF-8,'+encodeURIComponent(markup))
    }else present()
  }
}
