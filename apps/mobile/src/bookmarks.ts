import { uuid } from 'expo'
import { File, Paths } from 'expo-file-system'

export const categories=['代码','方案','指令','笔记'] as const
export type Category=typeof categories[number]
export type Source={
  sourceTitle?:string,sourceSessionId?:string,sourceTurnId?:string,sourceKind:'mac'|'direct'|'external'
}
export type Bookmark=Source & {id:string,text:string,category:Category,createdAt:number}

const file=()=>new File(Paths.document,'bookmarks.json')

export function bookmarks():Bookmark[]{
  const f=file()
  return f.exists?JSON.parse(f.textSync()):[]
}

export function addBookmark(text:string,source:Source){
  const item:Bookmark={...source,id:uuid.v4(),text,category:text.includes('```')?'代码':'笔记',createdAt:Date.now()}
  file().writeSync(JSON.stringify([item,...bookmarks()]))
  return item
}

export function updateBookmark(id:string,category?:Category){
  const rows=bookmarks().flatMap(b=>b.id!==id?[b]:category?[{...b,category}]:[])
  file().writeSync(JSON.stringify(rows))
  return rows
}

export function findBookmarks(rows:Bookmark[],query:string,category?:Category){
  const term=query.trim().toLowerCase()
  return rows.filter(b=>(!category || b.category===category) &&
    (!term || b.text.toLowerCase().includes(term) || b.sourceTitle?.toLowerCase().includes(term)))
}
