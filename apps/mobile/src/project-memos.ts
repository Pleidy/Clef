import { File, Paths } from 'expo-file-system'

type Memo={text:string,autoAttach:boolean,updatedAt:number}
const file=()=>new File(Paths.document,'project-memos.json')

function memos():Record<string,Memo>{
  const f=file()
  return f.exists?JSON.parse(f.textSync()):{}
}

export function projectMemo(project:string):Memo|undefined{
  return memos()[project]
}

export function saveMemo(project:string,text:string,autoAttach:boolean){
  const memo={text,autoAttach,updatedAt:Date.now()}
  file().writeSync(JSON.stringify({...memos(),[project]:memo}))
  return memo
}

export function taskPrompt(text:string,memo?:Memo){
  if(!memo?.autoAttach || !memo.text.trim())return text
  const note='【项目协作备忘】\n'+memo.text.trim()
  return text.endsWith(note)?text:[text,note].filter(Boolean).join('\n\n')
}
