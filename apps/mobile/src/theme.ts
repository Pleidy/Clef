import { DynamicColorIOS } from 'react-native'
import { light as base, dark as night } from '@clef/design-tokens'

export const light = { ...base, page:'#F9F9FA', surface:'#FFFFFF', rail:'#F0F2F6', active:'#ECF0F5', ink:'#17191E',
  soft:'#525967', muted:'#656D7B', blue:'#1265DA', accent:'#1265DA', selection:'#E5EFFF', promptBackground:'#E5EFFF',
  promptInk:'#132E52', line:'rgba(31,46,70,.11)', disabled:'#E9ECF0', glass:'#FFFFFF', send:'#1265DA', dim:'#C3C8D1',
  frost:'rgba(255,255,255,.78)', edge:'rgba(25,42,66,.13)', shine:'rgba(255,255,255,.9)',
  add:'#E1F4E6', remove:'#FFE8E8', red:'#B52E43', amber:'#905000', green:'#12684D', purple:'#8048A6', code:'#245EAA' }
export const dark = { ...night, page:'#141518', surface:'#222429', rail:'#2B2E35', active:'#30333A', ink:'#F3F4F7',
  soft:'#C3C8D1', muted:'#A8AFBC', blue:'#86B9FF', accent:'#86B9FF', selection:'#1D3656', promptBackground:'#1D3656',
  promptInk:'#E6F1FF', line:'rgba(233,239,255,.12)', disabled:'#44474E', glass:'#32353C', send:'#1265DA', dim:'#646975',
  frost:'rgba(50,53,60,.78)', edge:'rgba(255,255,255,.17)', shine:'rgba(255,255,255,.23)',
  purple:'#CE9BFF', code:'#90BFFF' }
export const sizes = { h1: 22, h2: 19, body: 16, small: 13, margin:18, tap:44, navGroup:92, nav:52, modelInset:20, imageGap:6, draftGap:8, bubble:316, fade:16, dockFade:48, bodyImage:280, capsule:54, model:44,
  picture:13, file:15, block:16, card:20, status:24, sheet:30, drawer:28, drawerRow:64, draft:68, document:122 }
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
