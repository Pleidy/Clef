import { expect, it, vi } from 'vitest'
import { foldPosition, shouldFold, anchorOffset, draftRow, fileReference, fileSections, imageRow, modelWidth, readingSpace, titleWidth } from '../src/layout'

vi.mock('react-native', () => ({ DynamicColorIOS: ({light}:{light:string})=>light }))

it('reserves the measured header, keyboard and composer without moving a held viewport',()=>{
  expect(readingSpace(99,128)).toEqual({start:124,end:140,arrow:140})
  const typing=readingSpace(99,312+78+44)
  expect(typing).toEqual({start:124,end:446,arrow:446})
  expect(readingSpace(99,128,typing.end-60)).toEqual({start:124,end:386,arrow:140})
  expect(readingSpace(111,128+62+80)).toEqual({start:136,end:282,arrow:282})
})

it('cancels the FlashList header for jumps and preserves the saved inset on return',()=>{
  const start=readingSpace(99,128).start
  expect(start+anchorOffset(start)).toBe(0)
  expect(start+anchorOffset(start,35)).toBe(35)
  expect(start+anchorOffset(start,-8)).toBe(-8)
})

it('centers a single line using the wider action group on both sides',()=>{
  expect(titleWidth(390,false)).toBe(250)
  expect(titleWidth(390,true)).toBe(154)
})

it.each([[1,168,0],[2,120,0],[3,98,0],[4,74,0],[5,74,1],[7,74,3],[12,74,8]])(
  'keeps %i images in one row with the count on the fourth thumbnail',(count,side,extra)=>{
    expect(imageRow(count,354)).toEqual({side,visible:count-extra,extra})
  })

it('reserves a count tile when a mixed draft runs out of space or exceeds four tiles',()=>{
  expect(draftRow([68,68,68,122],354)).toEqual({visible:4,extra:0})
  expect(draftRow([68,68,68,122],320)).toEqual({visible:3,extra:1})
  expect(draftRow([122,122,122],354)).toEqual({visible:2,extra:1})
  expect(draftRow(Array(12).fill(68),354)).toEqual({visible:3,extra:9})
})

it('recognizes only standalone quoted absolute file references outside code',()=>{
  const path='/项目/录屏 1.mp4'
  const line='@"'+path+'"'
  expect(fileReference('  '+line)).toBe(path)
  for (const text of ['看 '+line,line+' 已更新','@'+path,'@"录屏.mp4"']) expect(fileReference(text)).toBeUndefined()
  const code='~~~\n'+line+'\n~~~'
  expect(fileSections('前文\r\n'+line+'\r\n'+code)).toEqual([{text:'前文'},{text:line,path},{text:code}])
})

it('gives effort, permission and the arrow priority over the model name',()=>{
  expect(modelWidth(354,154)).toBe(180)
  expect(modelWidth(284,264)).toBe(0)
})

it('keeps the final line fixed on collapse, adding top space only when scrolling cannot compensate',()=>{
  expect(shouldFold(true,false,false)).toBe(true)
  expect(shouldFold(false,false,false)).toBe(false)
  expect(shouldFold(true,true,false)).toBe(false)
  expect(shouldFold(true,false,true)).toBe(false)
  for(const offset of [0,60,650]){
    const next=foldPosition(offset,400,100)
    expect(100+next.padding+offset-next.offset).toBe(400)
  }
})
