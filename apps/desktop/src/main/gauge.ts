import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import type { MetricSnapshot } from '../ports'

const markup=`<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
*{box-sizing:border-box} body{display:grid;place-items:center;margin:0;height:100vh;color:#18253b;font:10px -apple-system,sans-serif}
main{background:conic-gradient(#16ab99 var(--arc,0deg),#a1abbe66 0);border:4px solid #ffffffb8;padding:4px;
width:94px;height:94px;border-radius:50%;box-shadow:0 3px 13px #0003;-webkit-app-region:drag}
div{height:100%;border-radius:50%;background:#f9fbffea;display:grid;place-content:center;text-align:center}
b{font:650 23px -apple-system,sans-serif;font-variant-numeric:tabular-nums}small{margin-top:3px;color:#62697b}
button{position:absolute;right:10px;top:8px;opacity:0;cursor:pointer;border:0;background:#e7ebf2;border-radius:50%;width:18px;height:18px;-webkit-app-region:no-drag}
body:hover button{opacity:1}@media(prefers-reduced-motion:no-preference){main.active{box-shadow:0 0 14px #17b59770;transition:box-shadow .5s}}
@media(prefers-color-scheme:dark){div{background:#252937f7;color:white}small{color:#c6cbd6}main{border-color:#4c526277}}
</style><main><div><b>0</b>tok/s<small></small></div></main><button aria-label="Close">×</button>`
export function floating(close:()=>void) {
  let win:BrowserWindow|undefined
  return (s:MetricSnapshot,en:boolean,hide:boolean)=>{
    if(!s.settings.floating){win?.destroy();win=undefined;return}
    if(hide){win?.hide();return}
    const send=()=>win?.webContents.send('speed',s.rate,s.running,s.settings.animate,en)
    if(!win){
      const b=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      const w=win=new BrowserWindow({x:b.x+b.width-140,y:b.y+b.height-144,width:116,height:116,
        frame:false,transparent:true,hasShadow:false,resizable:false,alwaysOnTop:true,skipTaskbar:true,show:false,
        webPreferences:{preload:join(import.meta.dirname,'../preload/gauge.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
      w.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:false})
      w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
      w.webContents.on('will-navigate',e=>e.preventDefault())
      w.webContents.ipc.on('hideGauge',close)
      w.on('closed',()=>{if(win===w)win=undefined})
      w.webContents.once('did-finish-load',()=>{if(w===win){send();w.showInactive()}})
      void w.loadURL('data:text/html;charset=UTF-8,'+encodeURIComponent(markup))
    }else{
      if(!win.isVisible())win.showInactive()
      send()
    }
  }
}