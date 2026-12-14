import { writeFileSync } from 'node:fs'
import { dark, light, fontSize, lineHeight, radius, spacing, layout, shadow } from './index.ts'

const style = ['/* Generated from @clef/design-tokens. */', ':root {', '  color-scheme: light dark;']
const kebab = (name: string) => name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
for (const key of Object.keys(light) as (keyof typeof light)[]) {
  const value = light[key] === dark[key] ? light[key] : `light-dark(${light[key]}, ${dark[key]})`
  style.push(`  --clef-${kebab(key)}: ${value};`)
}
for (const [prefix, values] of Object.entries({ font: fontSize, leading: lineHeight, space: spacing, radius, layout })) {
  for (const [name, n] of Object.entries(values)) style.push(`  --clef-${prefix}-${kebab(name)}: ${n}px;`)
}
style.push(`  --clef-shadow-composer: ${shadow.composer} var(--clef-low-shadow);`,
  `  --clef-shadow-overlay: ${shadow.overlay} var(--clef-shadow);`)
writeFileSync(new URL('./tokens.css', import.meta.url), [...style, '}', ''].join('\n'))
