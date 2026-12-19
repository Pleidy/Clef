import { ipcRenderer } from 'electron'
window.addEventListener('DOMContentLoaded',()=>{
  const ring=document.querySelector('main')!
  const rate=document.querySelector('b')!
  const sub=document.querySelector('small')!
  document.querySelector('button')!.onclick=()=>ipcRenderer.send('hideGauge')
  ipcRenderer.on('speed',(_,num:number,running:number|null,animate:boolean,en:boolean)=>{
    rate.textContent=String(num)
    ring.style.setProperty('--arc',Math.min(360,num*1.8)+'deg')
    ring.classList.toggle('glow',animate)
    ring.classList.toggle('active',num>0)
    sub.textContent=running!==null?'▶ '+running:num?(en?'Active':'生成中'):(en?'Idle':'待机')
  })
})