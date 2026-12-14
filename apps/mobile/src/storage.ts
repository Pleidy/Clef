import { clearAttachments } from './attachments'
import { File, FileMode, Paths } from 'expo-file-system'
import { launchImageLibraryAsync } from 'expo-image-picker'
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
  open(photo: Photo) { return image(photo).open(FileMode.ReadOnly) },
  remove(photo: Photo) {
    const file = image(photo)
    if (file.exists) file.delete()
  },
  forget(id: string) {
    try { clearAttachments(id) } catch { /* continue removing credentials and drafts */ }
    const state = this.load(id)
    for (const draft of [...Object.values(state.drafts), ...state.messages.map(m => m.draft)]) {
      for (const p of draft.photos ?? []) this.remove(p)
    }
    const file = data(id)
    if (file.exists) file.delete()
  },
}
export async function pick(): Promise<Photo[]> {
  const selection = await launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true })
  return Promise.all((selection.assets ?? []).map(async a => {
    const extension = a.mimeType === 'image/png' ? 'png' : a.mimeType === 'image/heic' ? 'heic'
      : a.mimeType === 'image/webp' ? 'webp' : 'jpg'
    const file = randomId() + '.' + extension
    const dest = new File(Paths.document, file)
    await new File(a.uri).copy(dest)
    return { file, size: dest.size, extension } as Photo
  }))
}
