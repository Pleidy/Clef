import { File, Paths } from 'expo-file-system'
import { expect, it, vi } from 'vitest'

const files=new Map<string,string>()
vi.mock('expo-file-system',()=>({
  Paths:{document:'file://doc'},
  File:class {
    uri:string
    constructor(base:string,name:string){this.uri=base+'/'+name}
    get exists(){return files.has(this.uri)}
    moveSync(target:File){files.set(target.uri,files.get(this.uri)!);this.delete()}
    delete(){files.delete(this.uri)}
  }
}))

it('persists the cropped JPEG, notifies avatar subscribers and restores the Clef badge',async()=>{
  const prefs=await import('../src/avatar-prefs')
  const changed=vi.fn()
  const stop=prefs.subscribeAvatar(changed)
  const photo=new File(Paths.document,'picked.jpg')
  files.set(photo.uri,'jpeg')
  expect(prefs.avatarUri()).toBeUndefined()
  prefs.setAvatar(photo)
  expect(files.get('file://doc/user-avatar.jpg')).toBe('jpeg')
  expect(prefs.avatarUri()).toContain('file://doc/user-avatar.jpg')
  vi.resetModules()
  const restored=await import('../src/avatar-prefs')
  expect(restored.avatarUri()).toBe('file://doc/user-avatar.jpg')
  stop()
  prefs.setAvatar()
  expect(changed).toHaveBeenCalledOnce()
  expect(prefs.avatarUri()).toBeUndefined()
  expect(files.size).toBe(0)
})
