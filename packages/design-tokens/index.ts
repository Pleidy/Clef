// Numeric dimensions are CSS px on desktop and logical units in React Native.
export const light = {
  surface: '#ffffff', rail: '#f7f7f9', panel: '#f2f2f5', line: '#e5e5ea', dim: '#d9d9e1',
  muted: '#70707c', soft: '#575760', ink: '#202025', active: '#eceafd', accent: '#5d50d4',
  green: '#168361', amber: '#af6606', red: '#c83d50', stopped: '#747480', queued: '#92929f',
  add: '#eaf8f1', remove: '#fef0f0', blue: '#5d50d4', brand: '#6359de', primary: '#5d50d4',
  onPrimary: '#ffffff', terminal: '#20232d', terminalText: '#e7ecfa', terminalLabel: '#b8bfd3',
  provider: '#3b4153', claude: '#d97550', danger: '#c83d50', scrim: '#12142152', shadow: '#1414261f',
  lowShadow: '#1414260a',
} as const
export const dark = {
  ...light, surface: '#1b1b1e', rail: '#151518', panel: '#26262b', line: '#35353c', dim: '#484850',
  muted: '#9d9daa', soft: '#bdbdc6', ink: '#f2f2f5', active: '#34304f', accent: '#b0a6ff',
  green: '#5dceaa', amber: '#f6b960', red: '#ff8794', stopped: '#aaaaaf', queued: '#8c8c99',
  add: '#19352d', remove: '#3b2429', blue: '#b0a6ff', provider: '#454a59', danger: '#ff8794',
  shadow: '#00000066', lowShadow: '#00000033',
} as const
export const colors = { light, dark } as const
export const fontSize = { tag: 10, micro: 11, caption: 12, small: 13, body: 14, label: 16, heading: 17, subtitle: 19, title: 24, display: 24 } as const
export const lineHeight = { caption: 18, small: 20, body: 22, conversation: 24, heading: 24, title: 32 } as const
export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, section: 32 } as const
export const radius = { xs: 4, sm: 6, md: 8, lg: 12, xl: 16, composer: 18 } as const
export const layout = { sidebar: 272, toolbar: 56, inspector: 304, reading: 720, compactSidebar: 248, compactToolbar: 48 } as const
export const shadow = { composer: '0 2px 8px', overlay: '0 8px 24px' } as const
export const tokens = { colors, fontSize, lineHeight, spacing, radius, layout, shadow } as const
export type Theme = keyof typeof colors
