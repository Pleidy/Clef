import { it, expect, vi } from 'vitest'
import { ready } from 'react-native-libsodium'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { PhoneFrame } from '@clef/contracts'
import { uploads } from '../../../packages/engine/src/extensions/phone/uploads.ts'
import { task } from '../../../packages/engine/src/extensions/phone/tasks.ts'
import { command } from '../src/tasks'
import { Transfer } from '../src/photos'
import { pick } from '../src/storage'

const picker=vi.hoisted(()=>vi.fn())
const native=vi.hoisted(()=>({importPhoto:vi.fn(),importVideo:vi.fn()}))
const alert=vi.hoisted(()=>vi.fn())
vi.mock('expo',()=>({requireNativeModule:()=>native}))
vi.mock('react-native',()=>({Alert:{alert}}))
vi.mock('expo-file-system',()=>({File:class { constructor(uri){ this.size=uri.includes('large')?34000000:512 } }}))
vi.mock('expo-image-picker',()=>({launchImageLibraryAsync:picker,UIImagePickerPreferredAssetRepresentationMode:{Current:'current'}}))

it('imports mixed media in selection order and asks before compressing only oversized videos',async()=>{
  picker.mockResolvedValue({assets:[
    {uri:'file:///one.png',fileName:'one.png',type:'image'},
    {uri:'file:///clip.mov',fileName:'clip.MOV',type:'video'},
    {uri:'file:///large.mov',fileName:'large.mov',type:'video'},
    {uri:'file:///large2.mov',fileName:'skip.mov',type:'video'},
  ]})
  alert.mockImplementationOnce((_title,_message,actions)=>actions[1].onPress())
    .mockImplementationOnce((_title,_message,actions)=>actions[0].onPress())
  native.importPhoto.mockResolvedValue({file:'a',name:'one.png'})
  native.importVideo.mockResolvedValueOnce({file:'b',name:'clip.mov'}).mockResolvedValueOnce({file:'c',name:'large.mp4'})
  expect((await pick('library')).map(p=>p.name)).toEqual(['one.png','clip.mov','large.mp4'])
  expect(picker).toHaveBeenCalledWith(expect.objectContaining({mediaTypes:['images','videos'],allowsMultipleSelection:true,selectionLimit:12}))
  expect(native.importPhoto).toHaveBeenCalledTimes(1)
  expect(native.importVideo.mock.calls).toEqual([['file:///clip.mov','clip.MOV',false],['file:///large.mov','large.mov',true]])
  expect(alert).toHaveBeenCalledTimes(2)
})

it('resumes a mixed upload mid-video on the Mac and preserves the order, names and every byte',async()=>{
  await ready
  const dir=await mkdtemp(join(tmpdir(),'clef-media-test-'))
  const owner={deviceId:'phone',generation:1}
  const sender=[]
  const examples=process.env.CLEF_TEST_MEDIA
  const bytes=examples?await Promise.all(['photo.png','clip.mov'].map(name=>readFile(join(examples,name)))):
    [Buffer.from('photo'),Buffer.alloc(49152*10+21,47)]
  const media=bytes.map((data,i)=>({name:i?'录屏.mov':'照片.png',file:String(i),size:data.length,extension:i?'mov':'png'}))
  const files={remove(){},open({file}){
    let offset=0
    return {readBytes:async n=>bytes[Number(file)].subarray(offset,offset+=n),close(){}}
  }}
  const make=()=>new Transfer(media,files,f=>sender.push(f),true,true)
  let receiver=uploads(dir,owner)
  let transfer=make()
  try {
    transfer.begin()
    let interrupted=false, resumed=0
    while(sender.length){
      const frame=PhoneFrame.parse(sender.shift())
      const report=PhoneFrame.parse(await receiver.receive(frame))
      expect(report.status).not.toBe('failed')
      if(!interrupted && transfer.index===1 && report.received>=49152){
        interrupted=true
        transfer.cancel(false)
        sender.length=0
        await receiver.close(true)
        receiver=uploads(dir,owner)
        transfer=make()
        transfer.begin()
        continue
      }
      if(interrupted && transfer.index===1 && frame.part.kind==='begin')resumed=report.received
      await transfer.advance(report)
    }
    expect(resumed).toBe(49152)
    const paths=receiver.paths(transfer.ids)
    expect(paths.map(p=>basename(p))).toEqual(['照片.png','录屏.mov'])
    const draft={text:'分析录屏',execution:{routeId:'codex'},project:'clef:temporary',photos:media}
    for(const attempt of [undefined,'running']){
      const frame=command({id:'op',key:'chat',draft,attempt,sent:true,attachments:transfer.ids})
      const result=task(frame.body,paths,{projects:[],profiles:[]},'phone','op')
      expect(result.body.kind).toBe(attempt?'resume':'dispatch')
      expect(result.body.prompt).toBe(['分析录屏',...paths.map(path=>'附件 · '+path)].join('\n'))
      expect(result.body.attachments.map(p=>basename(p))).toEqual(['照片.png','录屏.mov'])
    }
    for(let i=0;i<paths.length;i++)expect((await readFile(paths[i])).equals(bytes[i])).toBe(true)
  }finally{
    await receiver.close()
    await rm(dir,{recursive:true,force:true})
  }
})
