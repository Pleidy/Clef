import { memo, type ReactNode } from 'react'
import { DynamicColorIOS, Text, View } from 'react-native'
import type Prism from 'prismjs'
import { colors } from './theme'
import { s } from './ui'

const loaders: Record<string,()=>void> = {
  typescript:()=>require('prismjs/components/prism-typescript.js'),
  jsx:()=>require('prismjs/components/prism-jsx.js'),
  tsx:()=>{loaders.typescript();loaders.jsx();require('prismjs/components/prism-tsx.js')},
  json:()=>require('prismjs/components/prism-json.js'),
  python:()=>require('prismjs/components/prism-python.js'),
  bash:()=>require('prismjs/components/prism-bash.js'),
  swift:()=>require('prismjs/components/prism-swift.js'),
  sql:()=>require('prismjs/components/prism-sql.js'),
  diff:()=>require('prismjs/components/prism-diff.js'),
  go:()=>require('prismjs/components/prism-go.js'),
  rust:()=>require('prismjs/components/prism-rust.js'),
  java:()=>require('prismjs/components/prism-java.js'),
  c:()=>require('prismjs/components/prism-c.js'),
  cpp:()=>{loaders.c();require('prismjs/components/prism-cpp.js')},
  yaml:()=>require('prismjs/components/prism-yaml.js'),
  css:()=>require('prismjs/components/prism-css.js'),
  markup:()=>require('prismjs/components/prism-markup.js'),
}
const aliases:Record<string,string>={sh:'bash',shell:'bash',zsh:'bash',ts:'typescript',py:'python',rs:'rust',yml:'yaml',
  html:'markup',xml:'markup',svg:'markup',h:'c',hpp:'cpp',cc:'cpp','c++':'cpp'}
const blue = DynamicColorIOS({ light: '#245eaa', dark: '#90bfff' })
const purple = DynamicColorIOS({ light: '#8048a6', dark: '#ce9bff' })
const green = DynamicColorIOS({ light: '#147056', dark: '#87ddae' })
const syntax = new Map([
  ['string', green], ['inserted', green], ['keyword', purple], ['boolean', purple],
  ['number', purple], ['function', blue], ['class-name', blue], ['property', blue],
  ['comment', colors.muted], ['deleted', colors.red], ['tag',purple], ['selector',blue],
])
function paint(stream:Prism.TokenStream){
  const rows:ReactNode[][]=[[]]
  function visit(token:Prism.TokenStream,color?:ReturnType<typeof syntax.get>):void{
    if(Array.isArray(token))return token.forEach(t=>visit(t,color))
    if(typeof token!=='string')return visit(token.content,syntax.get(token.type)??color)
    token.split('\n').forEach((text,i)=>{
      if(i)rows.push([])
      const row=rows.at(-1)!
      if(text)row.push(color?<Text key={row.length} style={{color}}>{text}</Text>:text)
    })
  }
  visit(stream)
  return rows
}

export const CodeLines=memo(function CodeLines({name,text,first=1,line,locate,wrap}:{name:string,text:string,first?:number,line?:number,locate?(y:number):void,wrap?:boolean}){
  const Prism:typeof import('prismjs')=require('prismjs')
  const lang=Object.hasOwn(aliases,name)?aliases[name]:name
  if(!Prism.languages[lang] && Object.hasOwn(loaders,lang))loaders[lang]()
  const grammar=Prism.languages[lang]
  const lines=grammar && typeof grammar==='object'?paint(Prism.tokenize(text,grammar)):text.split('\n')
  return <View style={{paddingVertical:10}}>
    {lines.map((value,i)=>{
      const selected=first+i===line
      return <View key={i} onLayout={selected?e=>locate?.(e.nativeEvent.layout.y):undefined}
        style={{flexDirection:'row',backgroundColor:selected?colors.selection:undefined}}>
        <Text style={[s.mono,{width:22+String(first+lines.length).length*9,textAlign:'right',paddingRight:10,color:colors.muted}]}>{first+i}</Text>
        <Text selectable style={[s.mono,{paddingRight:12},wrap && {flex:1}]}>{value}</Text>
      </View>
    })}
  </View>
})
