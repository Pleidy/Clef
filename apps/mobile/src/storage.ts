import { cacheUpload, clearAttachments, entry, fetchAttachment, type Asset } from './attachments'
import { File, FileMode, Paths } from 'expo-file-system'
import { requireNativeModule } from 'expo'
import type { Client } from './client'
import { launchCameraAsync, launchImageLibraryAsync, requestCameraPermissionsAsync, UIImagePickerPreferredAssetRepresentationMode } from 'expo-image-picker'
import { randomId } from './crypto'
import { empty, type Local, type Photo } from './tasks'

const data = (id: string) => new File(Paths.document, 'messages-' + id + '.json')
export const image = (photo: Photo) => new File(Paths.document, photo.file)
export const storage = {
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
    const item = entry(client.current!.deviceId, turn, index, asset)
    const uri = await fetchAttachment(client, subscription, item, () => {})
    return preview().importPhoto(uri, asset.name)
  },
  open(photo: Photo) { return image(photo).open(FileMode.ReadOnly) },
  remove(photo: Photo) {
    const file = image(photo)
    if (file.exists) file.delete()
  },
  forget(id: string) {
    try { clearAttachments(id) } catch { /* continue removing credentials and drafts */ }
    const state = this.load(id)
    for (const draft of [...Object.values(state.drafts), ...state.messages.map(m => m.draft), ...Object.values(state.retrieved ?? {}).map(r=>r.draft)]) {
      for (const p of draft.photos ?? []) this.remove(p)
    }
    const file = data(id)
    if (file.exists) file.delete()
  },
}
export const preview = () => requireNativeModule('ClefPreview')
export async function pick(source: 'camera' | 'library' | 'files' | 'paste'): Promise<(Photo | {name:string, error:string})[]> {
  if (source === 'files') return preview().pickFiles()
  if (source === 'paste') return [await preview().pasteImage()]
  if (source === 'camera' && !(await requestCameraPermissionsAsync()).granted) throw Error('请在系统设置中允许使用相机。')
  const selection = source === 'camera' ? await launchCameraAsync({ mediaTypes: ['images'], quality: 1 }) :
    await launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, quality: 1,
      preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Current })
  const items = []
  for (const a of selection.assets ?? []) {
    const name = a.fileName ?? ('照片.' + a.uri.split('.').at(-1))
    try { items.push(await preview().importPhoto(a.uri, name)) }
    catch { items.push({ name, error: '无法读取' }) }
  }
  return items
}
