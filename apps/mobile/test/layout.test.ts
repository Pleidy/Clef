import { expect, it, vi } from 'vitest'
import { foldPosition, shouldFold, anchorOffset, uploadDiameter, draftRow, fileReference, fileSections, imageGrid, chatRegion, menuPlacement, composerInset, modelWidth, readingSpace, titleWidth } from '../src/layout'

vi.mock('react-native', () => ({ DynamicColorIOS: ({light}:{light:string})=>light }))

it('anchors the attachment menu above the settled input on a 13 Pro after keyboard dismissal',()=>{
  const safe={left:0,right:0,top:47,bottom:34}
  const layout=menuPlacement({barHeight:54+44},390,844,safe)
  expect(layout).toEqual({left:18,width:354,bottom:136,maxHeight:653})
  // The pre-dismissal tap at y=442 used to leave the menu ending at y=414.
  expect(844-layout.bottom!).toBe(708)
  expect(844-layout.bottom!-190).toBeGreaterThan(440)
})

it('keeps multiline and landscape attachment menus scrollable inside the safe area',()=>{
  const safe={left:47,right:47,top:0,bottom:21}
  const layout=menuPlacement({barHeight:126+44},844,390,safe)
  expect(layout).toEqual({left:65,width:420,bottom:195,maxHeight:187})
  expect(composerInset(0)).toBe(8)
  expect(menuPlacement({barHeight:98},260,568,{...safe,left:0,right:0}).width).toBe(224)
})

it('centers the measured menu above the bubble or below it when near the header',()=>{
  const safe={left:0,right:0,top:47,bottom:34}
  const bubble={x:266,y:291,width:106,height:45}
  const anchor={message:{x:275,y:313},bubble}
  expect(chatRegion(anchor,844,safe)).toEqual({top:99,end:716,before:291,after:336})
  expect(menuPlacement(anchor,390,844,safe,164)).toEqual({left:208,width:164,top:239,height:44})
  expect(menuPlacement({...anchor,bubble:{...bubble,y:112}},390,844,safe,164))
    .toEqual({left:208,width:164,top:165,height:44})
})

it('positions both rows of a measured grid above or below the message inside the reading area',()=>{
  const safe={left:0,right:0,top:47,bottom:34}
  const bubble={x:150,y:450,width:220,height:46}
  const anchor={message:{x:288,y:474},bubble}
  expect(menuPlacement(anchor,390,844,safe,318,120)).toEqual({left:54,width:318,top:322,height:120})
  expect(menuPlacement({...anchor,bubble:{...bubble,y:168}},390,844,safe,318,120).top).toBe(222)
  const landscape=menuPlacement({message:{x:810,y:240},bars:{top:70,bottom:154}},844,390,
    {left:47,right:47,top:0,bottom:21},318,120)
  expect(landscape).toEqual({left:461,width:318,top:92,height:120})
})

it('reserves measured bars and uses the press in a viewport-filling bubble',()=>{
  const safe={left:0,right:0,top:47,bottom:34}
  const anchor={message:{x:301,y:320},bubble:{x:56,y:-300,width:316,height:1278},bars:{top:112,bottom:410}}
  expect(menuPlacement(anchor,390,844,safe,480)).toEqual({left:18,width:354,top:248,height:44})
  expect(chatRegion({barHeight:170},844,safe)).toMatchObject({top:99,end:644})
})

it('clamps text menus inside landscape cutouts and small displays',()=>{
  const safe={left:47,right:47,top:0,bottom:21}
  const first=menuPlacement({message:{x:8,y:45}},844,390,safe,180)
  const last=menuPlacement({message:{x:830,y:240}},844,390,safe,180)
  expect(first.left).toBe(65)
  expect(first.top).toBe(73)
  expect(last.left+last.width).toBe(844-65)
  expect(last.top).toBe(168)
  const small=menuPlacement({message:{x:258,y:12}},260,568,{...safe,left:0,right:0},340)
  expect(small.width).toBe(224)
  expect(small.left).toBe(18)
  expect(small.height).toBe(44)
})

it('positions file menus by the press and chat options above the entire row',()=>{
  const safe={left:0,right:0,top:47,bottom:34}
  expect(menuPlacement({x:15,y:58},390,844,safe,148)).toEqual({left:12,width:148,top:86,height:44})
  expect(menuPlacement({x:380,y:740,before:690,after:760},390,844,safe,236)).toEqual({left:142,width:236,top:638,height:44})
})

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

it.each([[1,168,0,1],[2,120,0,2],[3,98,0,3],[4,120,0,2],[5,98,0,3],[7,98,0,3],[12,98,3,3]])(
  'lays out %i images in a compact grid with overflow on the ninth thumbnail',(count,side,extra,columns)=>{
    expect(imageGrid(count,354)).toEqual({side,visible:count-extra,extra,columns})
    expect(imageGrid(count,252).side*columns+6*(columns-1)).toBeLessThanOrEqual(252)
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

it('keeps upload progress compact on screenshots and multi-photo tiles',()=>{
  expect(uploadDiameter(168,168)).toBe(42)
  expect(uploadDiameter(77,168)).toBe(34)
  expect(uploadDiameter(74,74)).toBe(34)
  expect(uploadDiameter(168,74)).toBe(34)
  expect(uploadDiameter(120,120)).toBe(42)
})
