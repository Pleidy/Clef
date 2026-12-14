import { DynamicColorIOS } from 'react-native'
import { light as base, dark as night } from '@clef/design-tokens'

export const light = { ...base, ink: '#17181a', muted: '#686a70', soft: '#62646a', rail: '#f5f5f6', active: '#eeeeef', accent: '#17181a', line: '#e9e9eb',
  blue: '#176acb', selection: '#e7f1ff', send: '#338bf0', promptBackground: '#e7f2ff', promptInk: '#142f51' }
export const dark = { ...night, ink: '#f5f5f7', surface: '#19191b', rail: '#27272a', active: '#333336', accent: '#f5f5f7', line: '#36363a',
  blue: '#93c0ff', selection: '#193555', send: '#338bf0', promptBackground: '#173557', promptInk: '#e8f4ff' }
export const sizes = { h1: 27, h2: 17, body: 16, small: 13 }
type Token = keyof typeof light
export const colors = Object.fromEntries((Object.keys(light) as Token[]).map(k =>
  [k, DynamicColorIOS({ light: light[k], dark: dark[k] })])) as Record<Token, ReturnType<typeof DynamicColorIOS>>
