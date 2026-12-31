import { type ComponentRef, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import type { Catalog } from '@clef/contracts'
import type { Client } from './client'
import { policy } from './tasks'
import { colors } from './theme'
import { EmptyState, Icon, s } from './ui'

export const temporary = 'clef:temporary'
type Project = Catalog['projects'][number]

// The phone catalog has no directory paths. Number names before filtering so
// the picker and the new-chat label always refer to the same catalog entry.
export function projectLabels(projects: Catalog['projects']) {
  const names = new Map<string, Project[]>()
  const labels = new Map<string, string>()
  for (const p of projects) {
    const key = p.name.trim().toLowerCase()
    const group = names.get(key) ?? []
    group.push(p)
    names.set(key, group)
  }
  for (const group of names.values()) {
    if (group.length > 1) group.forEach((p, i) => labels.set(p.id, p.name + '（' + (i + 1) + '）'))
  }
  return labels
}

export function ProjectPicker({ client, project, labels, close, choose }: {
  client: Client, project?: string, labels: Map<string, string>, close(): void, choose?(id:string):void
}) {
  const [search, setSearch] = useState('')
  const list = useRef<ComponentRef<typeof ScrollView>>(null)
  const { projects } = client.local.catalog
  const { chats, folders } = client.local
  const recent = useMemo(() => {
    const result = new Map<string, { title: string, at: number }>()
    if (!labels.size) return result
    for (const row of client.visibleSummary.sessions) {
      const id = row.projectId
      const pref = chats?.[row.session]
      if (!id || !labels.has(id) || row.parentSessionId || row.continuation || pref?.archived) continue
      const at = Math.max(row.updatedAt ?? 0, row.endedAt ?? row.startedAt ?? 0, pref?.activityAt ?? 0)
      if (at >= (result.get(id)?.at ?? 0)) result.set(id, { title: pref?.name || row.title, at })
    }
    return result
  }, [client.summary, chats, client.listRevision, labels])

  const query = search.trim().toLowerCase()
  const showTemporary = '临时工作区'.includes(query)
  const filtered = projects.filter(p => (labels.get(p.id) ?? p.name).toLowerCase().includes(query))
  const hasDivider = showTemporary && !!filtered.length
  // Keep the search field stationary when filtering down to one or zero rows.
  const height = Math.min(7, projects.length + 1) * 46 +
    (projects.length ? 9 : 0) + (projects.some(p => p.id === project) ? 20 : 0)

  function option(p?: Project) {
    const id = p?.id ?? temporary
    const selected = project === id
    const label = labels.get(id) ?? p?.name ?? '临时工作区'
    const alias = folders?.[id]?.name
    const hint = labels.has(id) && (alias && alias !== p?.name ? alias : recent.get(id)?.title)
    return <Pressable key={id} accessibilityRole="button" accessibilityState={{selected}}
      onPress={() => { if(choose)choose(id);else client.project(id); close() }}
      style={({pressed}) => [s.row, { minHeight: selected && p ? 66 : 46, paddingHorizontal: 9, gap: 9,
        borderRadius: 11, backgroundColor: pressed ? colors.rail : undefined }]}>
      <Icon name={p ? 'folder' : 'desktopcomputer'} size={16} color={colors.soft}/>
      <View style={{flex:1,gap:2}}>
        <View style={[s.row,{gap:8}]}>
          <Text numberOfLines={1} ellipsizeMode="middle" style={[s.drawerLabel,{flexShrink:1}]}>{label}</Text>
          {!!hint && <Text numberOfLines={1} style={[s.caption,{flex:1,textAlign:'right'}]}>{hint}</Text>}
        </View>
        {selected && p && <Text style={s.caption}>{policy(p)}</Text>}
      </View>
      {selected && <Icon name="checkmark" size={16} color={colors.blue}/>}
    </Pressable>
  }
  return <>
    {!!projects.length && <View style={[s.row, { gap: 7, paddingHorizontal: 10, backgroundColor: colors.rail,
      borderRadius: 12, marginBottom: 8 }]}>
      <Icon name="magnifyingglass" size={15} color={colors.muted}/>
      <TextInput placeholderTextColor={colors.muted} style={[s.text,{flex:1,fontSize:15,paddingVertical:8}]} placeholder="搜索项目"
        accessibilityLabel="搜索项目" clearButtonMode="while-editing" autoCapitalize="none" autoCorrect={false}
        returnKeyType="search" value={search} onChangeText={value => {
          setSearch(value)
          list.current?.scrollTo({y:0,animated:false})
        }}/>
    </View>}
    <ScrollView ref={list} style={{height:showTemporary || filtered.length ? height : Math.max(height,148),flexGrow:0,flexShrink:1}} keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled" alwaysBounceVertical={false}>
      {showTemporary && option()}
      {hasDivider && <View style={{height:9,justifyContent:'center',marginHorizontal:9}}><View style={s.line}/></View>}
      {filtered.map(p => option(p))}
      {!showTemporary && !filtered.length && <EmptyState compact icon="magnifyingglass" title="没有匹配的项目"/>}
    </ScrollView>
  </>
}
