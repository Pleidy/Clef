import { t } from './language'

const lookalikes: Record<string,string> = {
  А:'A', В:'B', Е:'E', К:'K', М:'M', Н:'H', О:'O', Р:'P', С:'C', Т:'T', Х:'X', І:'I', Ј:'J',
  а:'a', е:'e', о:'o', р:'p', с:'c', х:'x', у:'y', і:'i', ј:'j', ѕ:'s', һ:'h', ӏ:'l',
  Α:'A', Β:'B', Ε:'E', Ζ:'Z', Η:'H', Ι:'I', Κ:'K', Μ:'M', Ν:'N', Ο:'O', Ρ:'P', Τ:'T', Υ:'Y', Χ:'X', ο:'o', ρ:'p', ν:'v'
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

export function markedText(value: string) {
  const parts: { text: string; label?: string }[] = []
  let start = 0
  for (const m of value.matchAll(/[\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u061c\u00ad]|\p{Zs}|[\p{Script=Cyrillic}\p{Script=Greek}]/gu)) {
    const char = m[0]
    if (char === ' ') continue
    const i = m.index
    if (char === '\u3000' && cjk.test(value[i-1]) && cjk.test(value[i+1])) continue
    let label: string
    if (lookalikes[char]) {
      const word = value.slice(0,i).match(/[\p{L}\d]+$/u)?.[0] ?? ''
      const rest = value.slice(i+1).match(/^[\p{L}\d]+/u)?.[0] ?? ''
      if (!/[a-z]/i.test(word + rest) && ![...word + rest].every(c => lookalikes[c])) continue
      label = (/\p{Script=Cyrillic}/u.test(char) ? t('西里尔字母','Cyrillic') : t('希腊字母','Greek')) +
        ' ' + char + t('，形似 ', ', looks like ') + lookalikes[char]
    } else if (/\p{Zs}/u.test(char)) label = t('特殊空格','Non-standard space')
    else if (/\p{Bidi_Control}/u.test(char)) label = t('双向控制符','Bidirectional control')
    else if (/[\u200b-\u200d\u2060\ufeff\u00ad]/u.test(char)) {
      if (char === '\u200d' && /[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f]$/u.test(value.slice(0,i)) &&
        /^\p{Extended_Pictographic}/u.test(value.slice(i+1))) continue
      label = t('零宽字符','Zero-width character')
    } else continue
    parts.push({text:value.slice(start,i)}, {text:char, label:label+' U+'+char.codePointAt(0)!.toString(16).toUpperCase().padStart(4,'0')})
    start = i + char.length
  }
  if (start) parts.push({text:value.slice(start)})
  return parts
}
