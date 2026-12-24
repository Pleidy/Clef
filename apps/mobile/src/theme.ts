import { DynamicColorIOS } from 'react-native'
import { light as base, dark as night } from '@clef/design-tokens'

export const light = { ...base, page:'#F9F9FA', surface:'#FFFFFF', rail:'#EDF0F4', active:'#EDF0F4', ink:'#17191E',
  soft:'#525967', muted:'#656D7B', blue:'#1265DA', accent:'#1265DA', selection:'#E5EFFF', promptBackground:'#E5EFFF',
  promptInk:'#132E52', line:'#DFE3E9', disabled:'#E9ECF0', glass:'#FFFFFF', send:'#1265DA', dim:'#C3C8D1',
  red:'#B52E43', amber:'#905000', green:'#12684D', purple:'#8048A6', code:'#245EAA' }
export const dark = { ...night, page:'#141518', surface:'#212329', rail:'#292C32', active:'#292C32', ink:'#F3F4F7',
  soft:'#C3C8D1', muted:'#A8AFBC', blue:'#86B9FF', accent:'#86B9FF', selection:'#1D3656', promptBackground:'#1D3656',
  promptInk:'#E6F1FF', line:'#373B44', disabled:'#44474E', glass:'#303239', send:'#1265DA', dim:'#646975',
  purple:'#CE9BFF', code:'#90BFFF' }
export const sizes = { h1: 22, h2: 19, body: 16, small: 13, margin:18, tap:44, navGroup:92, nav:52, modelInset:20, imageGap:6, draftGap:8, bubble:316, fade:16, dockFade:48, bodyImage:280, capsule:54, model:44,
  picture:13, file:15, block:16, status:24, sheet:30, drawer:28, drawerRow:64, draft:68, document:122 }
export const shadow = {
  light:'0 6px 28px rgba(23,40,66,.086), 0 2px 6px rgba(23,40,66,.02)',
  dark:'0 6px 26px rgba(0,0,0,.33), 0 2px 6px rgba(0,0,0,.13)',
  tab:'0 1px 5px rgba(21,33,59,.08)',
  drawer:'10px 0 32px rgba(17,29,52,.10)',
  hero:'0 6px 18px rgba(24,39,64,.075)',
  menu:'0 6px 28px rgba(18,30,56,.18)',
  thumb:'0 2px 10px rgba(23,40,66,.18)',
}
type Token = keyof typeof light
export const colors = Object.fromEntries((Object.keys(light) as Token[]).map(k =>
  [k, DynamicColorIOS({ light: light[k], dark: dark[k] })])) as Record<Token, ReturnType<typeof DynamicColorIOS>>
