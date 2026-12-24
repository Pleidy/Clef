import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { SearchHit } from '@clef/contracts'
import { s } from './ui'

export function SearchHits({title,hits,choose}:{title?:string,hits:SearchHit[],choose(hit:SearchHit):void}) {
  const [open,expand]=useState(false)
  const snippets=hits.filter(h=>h.source!=='title')
  return <View style={{gap:8,paddingVertical:8,paddingHorizontal:4}}>
    {!!title && <Pressable accessibilityRole="button" onPress={()=>choose(hits[0])}>
      <Text numberOfLines={1} style={s.drawerLabel}>{title}</Text>
    </Pressable>}
    {(open?snippets:snippets.slice(0,3)).map((hit,i)=>
      <Pressable key={i} accessibilityRole="button" accessibilityHint="跳到这一轮" onPress={()=>choose(hit)}>
        {!!hit.path && <Text numberOfLines={1} style={s.caption}>{hit.path} · 第 {hit.line} 行</Text>}
        <Text numberOfLines={2} style={s.caption}>{hit.before}<Text style={s.kicker}>{hit.match}</Text>{hit.after}</Text>
      </Pressable>)}
    {snippets.length>3 && <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} hitSlop={8} onPress={()=>expand(!open)}>
      <Text style={s.kicker}>{open?'收起':'展开其余 '+(snippets.length-3)+' 条'}</Text>
    </Pressable>}
  </View>
}
