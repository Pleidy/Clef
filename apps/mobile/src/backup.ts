import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { Directory, File, FileMode, Paths } from 'expo-file-system'
import { strFromU8, strToU8 } from 'fflate'
import { crypto_pwhash, crypto_pwhash_ALG_ARGON2ID13, randombytes_buf, ready } from 'react-native-libsodium'
import { randomId } from './crypto'
import { directImageUri, type ChatIndex, type Direct, type DirectMessage, type LocalChat } from './direct'
import { localPreview } from './preview'

const sharedFile=(extension:string)=>new File(Paths.cache,'clef-share-'+randomId()+extension)

export async function exportChat(chat:LocalChat,format:'md'|'png',dark:boolean,message?:DirectMessage){
  const items=(message?[message]:chat.messages).map(m=>({
    role:m.role,author:m.role==='user'?'我':m.choice?.model ?? chat.model ?? '助手',
    time:new Date(m.createdAt).toLocaleString(),
    text:m.kind==='divider'?'已清除上下文':[m.text,m.images?.length?'[图片 × '+m.images.length+']':''].filter(Boolean).join('\n'),
  }))
  if(format==='png'){
    const uri=await localPreview.renderShareImage(chat.title,'Clef · 本机聊天',items,dark)
    return localPreview.share(uri)
  }
  const file=sharedFile('.md')
  file.writeSync(['# '+chat.title,...items.map(i=>'## '+i.author+' · '+i.time+'\n\n'+i.text)].join('\n\n'))
  await localPreview.share(file.uri)
}

const contents=['bookmarks.json','project-memos.json','personas.json']
const json=(value:unknown)=>strToU8(JSON.stringify(value))

// Each archive has a fresh salt/key. Record order is authenticated by the nonce.
function records(password:string,salt:Uint8Array){
  const key=crypto_pwhash(32,strToU8(password),salt,2,64*1024*1024,crypto_pwhash_ALG_ARGON2ID13)
  const context=strToU8('Clef backup v1')
  let index=0
  return ()=>{
    const nonce=new Uint8Array(12)
    new DataView(nonce.buffer).setUint32(8,index++)
    return chacha20poly1305(key,nonce,context)
  }
}

export async function exportBackup(direct:Direct,password:string){
  await ready
  const salt=randombytes_buf(16)
  const next=records(password,salt)
  const file=sharedFile('.clefbackup')
  file.create()
  const handle=file.open(FileMode.WriteOnly)
  async function write(bytes:Uint8Array){
    const encrypted=next().encrypt(bytes)
    const length=new Uint8Array(4)
    new DataView(length.buffer).setUint32(0,encrypted.length)
    await handle.writeBytes(length)
    await handle.writeBytes(encrypted)
  }
  try{
    await handle.writeBytes(salt)
    const chats=direct.chats
    const data=contents.map(name=>{
      const f=new File(Paths.document,name)
      return f.exists?f.textSync():null
    })
    await write(json({count:chats.length,data}))
    for(const chat of chats){
      const messages=direct.messagesFor(chat)
      await write(json({...chat,messages}))
      for(const m of messages)for(const image of m.images ?? []){
        const uri=directImageUri(image)
        if(uri.startsWith('file://'))await write(await new File(uri).bytes())
      }
    }
    return file
  }finally{handle.close()}
}

export async function restoreBackup(direct:Direct,password:string,file:File){
  await ready
  const stage=new Directory(Paths.cache,'clef-restore-'+randomId())
  stage.create()
  const handle=file.open(FileMode.ReadOnly)
  try{
    const next=records(password,await handle.readBytes(16))
    async function read(){
      const length=await handle.readBytes(4)
      const size=new DataView(length.buffer,length.byteOffset,4).getUint32(0)
      if(size>file.size)throw Error('备份不完整')
      return next().decrypt(await handle.readBytes(size))
    }
    const {count,data}:{count:number,data:(string|null)[]}=JSON.parse(strFromU8(await read()))
    const index:ChatIndex[]=[]
    for(let i=0;i<count;i++){
      const {messages,...row}:LocalChat=JSON.parse(strFromU8(await read()))
      if(!/^[\w-]+$/.test(row.id))throw Error('无效会话标识')
      for(const m of messages)if(m.images)for(const [j,image] of m.images.entries()){
        if(!directImageUri(image).startsWith('file://'))continue
        const photo=new File(stage,randomId()+'.jpg')
        await photo.write(await read())
        m.images[j]=photo.name
      }
      new File(stage,row.id+'.json').writeSync(JSON.stringify({...row,messages}))
      index.push(row)
    }
    // Publish only after all records have authenticated, including the last photo.
    for(const entry of stage.list()){
      const folder=entry.name.endsWith('.jpg')?'direct-media':'direct-chats'
      entry.moveSync(new File(Paths.document,folder,entry.name),{overwrite:true})
    }
    contents.forEach((name,i)=>{
      const f=new File(Paths.document,name)
      if(data[i]==null)return
      if(!f.exists)return f.writeSync(data[i])
      const local=JSON.parse(f.textSync())
      const restored=JSON.parse(data[i])
      if(name==='project-memos.json')return f.writeSync(JSON.stringify({...local,...restored}))
      const ids=new Set(restored.map((row:{id:string})=>row.id))
      f.writeSync(JSON.stringify([...restored,...local.filter((row:{id:string})=>!ids.has(row.id))]))
    })
    direct.restoreIndex(index)
  }finally{handle.close();stage.delete()}
}
