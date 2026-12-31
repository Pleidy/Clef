import { File, type Directory } from 'expo-file-system'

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
