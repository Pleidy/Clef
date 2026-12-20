import { ipcRenderer } from 'electron'
window.addEventListener('DOMContentLoaded',()=>{
  const ring=document.querySelector('main')!
  const rate=document.querySelector('b')!
  const sub=document.querySelector('small')!
  document.querySelector('button')!.onclick=()=>ipcRenderer.send('hideGauge')
  ipcRenderer.on('speed',(_,num:number,status:string,animate:boolean,active:boolean,estimated:boolean)=>{
    rate.textContent=(estimated?'≈':'')+num
    rate.style.fontSize=rate.textContent.length>4?'18px':''
    ring.style.setProperty('--arc',Math.min(360,num*1.8)+'deg')
    ring.classList.toggle('glow',animate)
    ring.classList.toggle('active',active)
    sub.textContent=status
  })
})