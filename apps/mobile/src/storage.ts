import { cacheUpload, clearAttachments, entry, fetchAttachment, type Asset } from './attachments'
import { Directory, File, FileMode, Paths } from 'expo-file-system'
import { requireNativeModule } from 'expo'
import type { Client } from './client'
import { launchCameraAsync, launchImageLibraryAsync, requestCameraPermissionsAsync, UIImagePickerPreferredAssetRepresentationMode } from 'expo-image-picker'
import { Alert } from 'react-native'
import { randomId } from './crypto'
import { empty, type Local, type Photo } from './tasks'

const data = (id: string) => new File(Paths.document, 'messages-' + id + '.json')
export const image = (photo: Photo) => new File(Paths.document, photo.file)
// Picker imports live in Documents. Keep unconfirmed temporary imports together
// so a cold start can discard them without saving a draft or a list of filenames.
const imports = (device:string) => new Directory(Paths.document, 'clef-ephemeral-'+device)
export const storage = {
  temporary(photo:Photo, device:string) {
    const dir=imports(device)
    dir.create({idempotent:true})
    image(photo).moveSync(new File(dir,photo.file))
    photo.file=dir.name+'/'+photo.file
  },
  keep(photo:Photo) {
    const file=image(photo)
    const name=file.name
    file.moveSync(new File(Paths.document,name))
    photo.file=name
  },
  clearTemporary(device:string) {
    clearAttachments('ephemeral:'+device)
    const dir=imports(device)
    if(dir.exists)dir.delete()
  },
  load(id: string): Local {
    const file = data(id)
    return file.exists ? JSON.parse(file.textSync()) : empty()
  },
  save(id: string, state: Local) { data(id).writeSync(JSON.stringify(state)) },
  async stage(id:string,state:Local,current:()=>boolean) {
    const temp=new File(Paths.cache,'clef-draft-'+randomId()+'.tmp')
    let moved=false
    try {
      await temp.write(JSON.stringify(state))
      if (!current()) return
      temp.moveSync(data(id),{overwrite:true})
      moved=true
    } finally {
      if(!moved && temp.exists)temp.delete()
    }
  },
  cache(device: string, photo: Photo, asset: Asset) { cacheUpload(device, image(photo), asset) },
  async recover(client: Client, subscription: string, turn: string, index: number, asset: Asset): Promise<Photo> {
    const item = entry(client.mediaKey, turn, index, asset)
    const uri = await fetchAttachment(client, subscription, item, () => {})
    const photo:Photo=await preview().importPhoto(uri, asset.name)
    if(client.ephemeral)this.temporary(photo,client.current!.deviceId)
    return photo
  },
  open(photo: Photo) { return image(photo).open(FileMode.ReadOnly) },
  remove(photo: Photo) {
    const file = image(photo)
    if (file.exists) file.delete()
  },
  forget(id: string) {
    try { clearAttachments(id); this.clearTemporary(id) } catch { /* continue removing credentials and drafts */ }
    const state = this.load(id)
    for (const draft of [...Object.values(state.drafts), ...state.messages.map(m => m.draft), ...Object.values(state.retrieved ?? {}).map(r=>r.draft)]) {
      for (const p of draft.photos ?? []) this.remove(p)
    }
    const file = data(id)
    if (file.exists) file.delete()
  },
}
export const preview = () => requireNativeModule('ClefPreview')
function compressVideo(name:string) {
  return new Promise<boolean>(resolve=>Alert.alert('视频超过 32 MB', name+'\n可压缩副本后发送，原视频保持不变。',[
    {text:'跳过',style:'cancel',onPress:()=>resolve(false)},
    {text:'压缩副本',onPress:()=>resolve(true)},
  ]))
}

export async function pick(source: 'camera' | 'library' | 'files' | 'paste'): Promise<(Photo | {name:string, error:string})[]> {
  if (source === 'files') return preview().pickFiles()
  if (source === 'paste') return [await preview().pasteImage()]
  if (source === 'camera' && !(await requestCameraPermissionsAsync()).granted) throw Error('请在系统设置中允许使用相机。')
  const selection = source === 'camera' ? await launchCameraAsync({ mediaTypes: ['images'], quality: 1 }) :
    await launchImageLibraryAsync({ mediaTypes: ['images','videos'], allowsMultipleSelection: true, selectionLimit: 12, quality: 1,
      preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Current })
  const items = []
  for (const a of selection.assets ?? []) {
    const video = a.type === 'video' || a.mimeType?.startsWith('video/')
    const name = a.fileName || ((video ? '视频.' : '照片.') + a.uri.split('.').at(-1))
    try {
      if (!video) items.push(await preview().importPhoto(a.uri, name))
      else {
        const compress = new File(a.uri).size > 32 * 1024 * 1024
        if (compress && !await compressVideo(name)) continue
        const item: Photo = await preview().importVideo(a.uri, name, compress)
        items.push(compress && item.size > 32 * 1024 * 1024 ?
          {name,error:'压缩后仍超过 32 MB，请先剪短视频'} : item)
      }
    } catch { items.push({ name, error: video ? '视频导入失败，请尝试剪短或从文件中选择' : '无法读取' }) }
  }
  return items
}
