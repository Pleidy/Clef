import { DynamicColorIOS } from 'react-native'
import { light as base, dark as night } from '@clef/design-tokens'

const wechat = {accent:'#07C160', send:'#07C160', green:'#07C160', muted:'#888888', red:'#FA5151', amber:'#FA9D3B',
  classify:'#10AEFF', pin:'#929297', onPrimary:'#FFFFFF', serviceCloud:'#3B82F6', missingKey:'#B8BDC7'}
export const light = { ...base, ...wechat, page:'#EDEDED', paper:'#FFFFFF', chip:'#ECF2FA', chatTop:'#EDEDED', idleRow:'#F1F3F6', folder:'#F2F3F5', surface:'#FFFFFF', rail:'#F7F7F7', active:'#ECECEC', ink:'#111111',
  soft:'#555555', blue:'#576B95', selection:'#E3F7EB', promptBackground:'#95EC69', promptInk:'#111111',
  line:'rgba(0,0,0,0.08)', ephemeral:'#EFECE8', checklist:'#FFFFFF', disabled:'#E9ECF0', glass:'#FFFFFF', dim:'#B2B2B2',
  badge:'#EAEAEF', badgeInk:'#787880', policy:'#F1F1F1', subtitle:'#999999', secondary:'#777777',
  statusCard:'#FFFFFF', decision:'#F2F2F2', shortcut:'#494949', handle:'#D5D5D5',
  frost:'rgba(255,255,255,.78)', edge:'rgba(25,42,66,.13)', shine:'rgba(255,255,255,.9)',
  add:'#E1F4E6', remove:'#FFE8E8', purple:'#8048A6', code:'#245EAA' }
export const dark = { ...night, ...wechat, page:'#111111', paper:'#111111', chip:'#29394D', chatTop:'#191919', idleRow:'#202126', folder:'#38383D', surface:'#2C2C2C', rail:'#191919', active:'#242529', ink:'#E5E5E5',
  soft:'#C3C3C5', muted:'#A9A9AC', blue:'#A6BFEA', selection:'#193C2A', promptBackground:'#2B9954', promptInk:'#FFFFFF',
  line:'rgba(255,255,255,0.13)', ephemeral:'#302922', checklist:'#25262B', disabled:'#44474E', glass:'#32353C', dim:'#949497',
  badge:'#38383D', badgeInk:'#A8A8B0', policy:'#38383D', subtitle:'#A5A5AA', secondary:'#BCBCBF',
  statusCard:'#242529', decision:'#34363C', shortcut:'#FFFFFF', handle:'#555555',
  frost:'rgba(50,53,60,.78)', edge:'rgba(255,255,255,.17)', shine:'rgba(255,255,255,.23)',
  purple:'#CE9BFF', code:'#90BFFF' }
export const sizes = { h1: 22, h2: 19, body: 16, small: 13, margin:18, tap:44, navGroup:92, nav:52, modelInset:20, imageGap:6, draftGap:8, bubble:316, fade:16, dockFade:48, bodyImage:280, capsule:54, model:44,
  picture:13, file:15, block:16, card:12, status:12, sheet:16, drawer:28, drawerRow:70, draft:68, document:122 }
export const shadow = {
  light:'0 1px 3px rgba(22,38,64,.065), 0 8px 26px rgba(22,38,64,.085)',
  dark:'0 1px 3px rgba(0,0,0,.10), 0 7px 24px rgba(0,0,0,.12)',
  control:'0 1px 2px rgba(17,30,54,.08), 0 3px 9px rgba(17,30,54,.06)',
  surface:'0 1px 3px rgba(17,30,54,.04), 0 5px 18px rgba(17,30,54,.045)',
  drawer:'1px 0 4px rgba(17,29,52,.05), 10px 0 34px rgba(17,29,52,.10)',
  menu:'0 2px 5px rgba(18,30,56,.055), 0 10px 32px rgba(18,30,56,.12)',
}
type Token = keyof typeof light
export const colors = Object.fromEntries((Object.keys(light) as Token[]).map(k =>
  [k, DynamicColorIOS({ light: light[k], dark: dark[k] })])) as Record<Token, ReturnType<typeof DynamicColorIOS>>
