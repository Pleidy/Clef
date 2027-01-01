import { File, Paths } from 'expo-file-system'

const avatar=new File(Paths.document,'user-avatar.jpg')
const listeners=new Set<()=>void>()
let uri=avatar.exists?avatar.uri:undefined

export function subscribeAvatar(refresh:()=>void){
  listeners.add(refresh)
  return ()=>{listeners.delete(refresh)}
}

export const avatarUri=()=>uri

export function setAvatar(photo?:File){
  if(photo)photo.moveSync(avatar,{overwrite:true})
  else if(avatar.exists)avatar.delete()
  uri=photo?avatar.uri+'?v='+Date.now():undefined
  for(const refresh of listeners)refresh()
}
