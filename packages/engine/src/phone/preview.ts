import { constants, open, realpath, stat } from 'node:fs/promises'
import { basename, relative } from 'node:path'
import { projectPath } from '../files/project.ts'
import { clip } from '../projections/operation.ts'

export async function readable(root:string, path:string) {
  const target = await projectPath(root,path)
  const base = await realpath(root)
  if (base === '/' || relative(base,target).split('/').some(p=>p.startsWith('.')) ||
      /^(?:credentials|secrets?|auth|tokens?|settings|service[-_]account)\.json$/i.test(basename(target))) throw Error('无法读取文件')
  const meta = await stat(target)
  if (!meta.isFile() || meta.nlink !== 1) throw Error('无法读取文件')
  return target
}

export async function viewedImage(root:string, path:string) {
  if (!root || !/\.(png|jpe?g|webp|gif)$/i.test(path)) return
  const file = await readable(root,path).catch(()=>undefined)
  if (file && (await stat(file)).size <= 64*1024*1024) return path
}

export async function sourceWindow(target:string, line=1) {
  await using file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const first = Math.max(1,line-60)
  const input = file.createReadStream({encoding:'utf8',autoClose:false})
  let number=1, text=''
  for await (const data of input) {
    if (data.includes('\0')) throw Error('无法预览此文件')
    let start=0
    while (number<first) {
      const next=data.indexOf('\n',start)
      if(next<0)break
      number++
      start=next+1
    }
    if (number===first) text+=data.slice(start)
    if (text.length>=131072) break
  }
  if(!text && first>1)throw Error('未找到该行')
  const rows=text.split('\n',302)
  const body=clip(rows.slice(0,301).join('\n'),128*1024)
  return {text:body,first,more:body.length<text.length}
}
