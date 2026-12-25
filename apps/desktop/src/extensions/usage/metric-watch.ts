import { lstatSync, watch, type FSWatcher } from 'node:fs'

// FSEvents may miss appends under a recursive directory watch. Keep kqueue
// watches on recent transcripts, plus a bounded metadata sweep for missed events.
type Stamp={ino:number;mtimeMs:number;size:number}
type Probe={path:string; stamp:Stamp; directory:boolean; watcher?:FSWatcher}

export class TranscriptWatch {
  private entries:Probe[]=[]
  private hot=new Set<Probe>()
  private directories=new Set<string>()
  private recentDirs:Probe[]=[]
  private offset=0
  constructor(private changed:(path:string,discover:boolean)=>void){}
  add(path:string,directory:boolean){
    if(directory&&this.directories.has(path))return
    try{
      const s=lstatSync(path)
      if(directory?!s.isDirectory():!s.isFile())return
      if(directory)this.directories.add(path)
      this.entries.push({path,directory,stamp:{ino:s.ino,size:s.size,mtimeMs:s.mtimeMs}})
    }catch{ /* rotated during discovery */ }
  }
  start(){
    this.entries.sort((a,b)=>b.stamp.mtimeMs-a.stamp.mtimeMs)
    this.recentDirs=this.entries.filter(e=>e.directory).slice(0,12)
    for(const entry of this.entries){
      if(this.hot.size>=32)break
      if(!entry.directory)this.promote(entry)
    }
  }
  private promote(e:Probe){
    this.hot.delete(e)
    this.hot.add(e)
    if(this.hot.size>32){
      const oldest=this.hot.values().next().value!
      this.hot.delete(oldest)
      oldest.watcher?.close()
      oldest.watcher=undefined
    }
    if(e.watcher)return
    try{
      const w=watch(e.path,{persistent:false},event=>{
        if(e.watcher!==w)return
        if(event==='rename'){w.close();e.watcher=undefined}
        this.changed(e.path,event==='rename')
      })
      e.watcher=w
      w.on('error',()=>{w.close();if(e.watcher===w)e.watcher=undefined})
    }catch{ /* still covered by the stat sweep */ }
  }
  private check(e:Probe){
    let s
    try{s=lstatSync(e.path,{throwIfNoEntry:false})}catch{return}
    if(!s||s.isSymbolicLink()||s.isDirectory()!==e.directory){
      this.changed(e.path,true)
      return
    }
    const old=e.stamp
    if(s.ino===old.ino&&s.mtimeMs===old.mtimeMs&&s.size===old.size)return
    e.stamp={ino:s.ino,mtimeMs:s.mtimeMs,size:s.size}
    if(!e.directory){
      if(s.ino!==old.ino){e.watcher?.close();e.watcher=undefined}
      this.promote(e)
    }
    this.changed(e.path,e.directory)
  }
  sweep(){
    const checked=new Set([...this.hot,...this.recentDirs])
    for(const e of checked)this.check(e)
    for(let i=0;i<Math.min(64,this.entries.length);i++){
      const e=this.entries[this.offset++%this.entries.length]
      if(!checked.has(e))this.check(e)
    }
  }
  clear(){
    for(const e of this.hot)e.watcher?.close()
    this.hot.clear()
    this.directories.clear()
    this.recentDirs=[]
    this.entries=[]
    this.offset=0
  }
}
