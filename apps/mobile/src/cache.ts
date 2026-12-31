import { Directory, File, Paths } from 'expo-file-system'
import type { Direct } from './direct'

const accessed=new Map<string,number>()

export function touchMedia(file:File){
  accessed.set(file.uri,Date.now())
  return file.uri
}

export function mediaFiles(dir:Directory){
  return dir.exists?dir.list().filter((file):file is File=>file instanceof File):[]
}

export function mediaBytes(dir:Directory){
  return mediaFiles(dir).reduce((bytes,file)=>bytes+file.size,0)
}

export function trimMedia(dir:Directory,budget:number,expiresBefore:number,keep:(file:File)=>boolean){
  const entries=mediaFiles(dir).map(file=>{
    const modified=file.modificationTime ?? 0
    return {file,modified,last:accessed.get(file.uri) ?? modified,size:file.size}
  }).sort((a,b)=>b.last-a.last)
  let total=0
  for(const {file,modified,size} of entries){
    if(keep(file) || (modified>=expiresBefore && total+size<=budget))total+=size
    else{
      accessed.delete(file.uri)
      file.delete()
    }
  }
}

export function clearMedia(dir:Directory){
  for(const uri of accessed.keys())if(uri.startsWith(dir.uri+'/'))accessed.delete(uri)
  if(dir.exists)dir.delete()
}

function temporary(){
  return Paths.cache.list().filter(f=>f instanceof Directory?f.name.startsWith('clef-media-'):
    f.name.startsWith('clef-') && !f.name.startsWith('clef-draft-'))
}

export function cacheBytes(){
  return temporary().reduce((n,f)=>n+(f.size ?? 0),0)
}

export function storageUsage(direct:Direct){
  const total=(names:string[])=>names.reduce((n,name)=>n+(new File(Paths.document,name).size || 0),0)
  return {
    chats:direct.mediaBytes()+mediaBytes(new Directory(Paths.document,'direct-chats'))+
      total(['direct-index.json','direct-temporary.json','direct-drafts.json']),
    cache:cacheBytes(),
    settings:total(['bookmarks.json','project-memos.json','session-links.json','personas.json','security-prefs.json','direct-models.json','direct-prefs.json']),
  }
}

export function clearTemporaryCache(direct:Direct){
  for(const item of temporary()){
    if(item instanceof Directory)clearMedia(item)
    else item.delete()
  }
  direct.clearUnusedMedia()
}
