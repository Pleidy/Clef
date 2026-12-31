import { Pressable, StyleSheet, Switch, Text, View } from 'react-native'
import { colors } from './theme'
import { Icon, s, type SymbolName } from './ui'
import { effectiveSort, labels, modes, sorts, type ListView } from './session-list'

const icons: Record<ListView['mode'] | ListView['sort'], SymbolName> = {
  project: 'folder', repo: 'externaldrive', environment: 'desktopcomputer', status: 'waveform.path.ecg',
  time: 'clock', none: 'list.bullet', manual: 'line.3.horizontal', updated: 'clock.arrow.circlepath',
  created: 'calendar', title: 'textformat.abc',
}
function Choice({ label, icon, selected, detail, expanded, onPress }: {
  label: string, icon: SymbolName, selected?: boolean, detail?: string, expanded?: boolean, onPress?: () => void
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={detail ? label + '，' + detail : label} accessibilityState={{ selected, expanded, disabled: !onPress }} disabled={!onPress}
    onPress={onPress} style={[s.row, styles.option, selected && {backgroundColor:colors.selection}]}>
    <Icon name={icon} size={16} color={colors.soft}/>
    <Text style={[s.drawerLabel, { flex: 1 }, selected && styles.strong]}>{label}</Text>
    {detail && <Text style={s.caption}>{detail}</Text>}
    {selected == null && onPress && <Icon name={expanded ? 'chevron.up' : detail ? 'chevron.down' : 'chevron.right'} size={12} color={colors.muted}/>}
    {selected && <Icon name="checkmark" color={colors.green} size={14}/>}
  </Pressable>
}

export function ViewOptions({ view, setView, edit, manage, collapse, toggle, archive }: {
  collapse:boolean,toggle(value:boolean):void,archive():void
  view: ListView, setView(change: Partial<ListView>): void, edit?: () => void, manage(): void
}) {
  const locked = view.mode === 'time' || view.mode === 'status'
  const sort = effectiveSort(view)
  return <>
    <Text style={[s.muted,styles.menuTitle]}>分组方式</Text>
    <View style={{gap:8}}>
      {[['none',...modes.slice(0,2)] as const,modes.slice(2,5)].map(group => <View key={group[0]} style={[s.row,{gap:8}]}>
        {group.map(mode => {
          const selected = view.mode === mode
          const color = selected ? colors.green : colors.ink
          return <Pressable key={mode} accessibilityRole="button" accessibilityState={{selected}} onPress={()=>setView({mode})}
            style={[s.tap,{flex:1, flexDirection:'row',gap:5, height:44, borderRadius:6, backgroundColor:selected ? colors.selection : colors.surface}]}>
            <Icon name={icons[mode]} size={18} color={color}/><Text style={[s.drawerLabel,{color}]}>{labels[mode]}</Text>
          </Pressable>
        })}
      </View>)}
    </View>
    <View style={[s.listRow,{marginTop:10,borderRadius:10}]}>
      <View style={s.col}><Text style={s.text}>超过 3 个会话自动收缩</Text><Text style={s.caption}>首页收拢为 1 行摘要，置顶会话单独置顶</Text></View>
      <Switch accessibilityLabel="超过 3 个会话自动收缩" trackColor={{true:colors.green}} value={collapse} onValueChange={toggle}/>
    </View>
    <Text style={[s.muted,styles.menuTitle,{marginTop:10}]}>排序方式</Text>
    {locked && <Text style={[s.caption, styles.menuTitle]}>按{labels[view.mode]}分组时，固定按最近更新排列。</Text>}
    {sorts.map(key => <View key={key} accessibilityState={{disabled:locked && sort!==key}}>
      <Choice label={labels[key]} icon={icons[key]} selected={sort===key} onPress={locked ? undefined : ()=>setView({sort:key})}/>
    </View>)}
    <View style={s.line}/>
    {sort === 'manual' && edit && <Choice icon="line.3.horizontal" label="调整顺序" onPress={edit}/>}
    <Choice icon="folder" label="管理项目与自定义分组" onPress={manage}/>
    <Choice icon="archivebox" label="已归档会话" onPress={archive}/>
  </>
}

const styles=StyleSheet.create({
  option:{paddingHorizontal:12,minHeight:43,borderRadius:8,backgroundColor:colors.surface},
  menuTitle:{paddingVertical:7,paddingHorizontal:8},
  strong:{fontWeight:'600'},
})
