import Prism from 'prismjs'
import 'prismjs/components/prism-typescript.js'
import 'prismjs/components/prism-jsx.js'
import 'prismjs/components/prism-tsx.js'
import 'prismjs/components/prism-json.js'
import 'prismjs/components/prism-bash.js'
import 'prismjs/components/prism-python.js'
import 'prismjs/components/prism-go.js'
import 'prismjs/components/prism-rust.js'
import 'prismjs/components/prism-swift.js'
import 'prismjs/components/prism-java.js'
import 'prismjs/components/prism-kotlin.js'
import 'prismjs/components/prism-c.js'
import 'prismjs/components/prism-cpp.js'
import 'prismjs/components/prism-yaml.js'
import 'prismjs/components/prism-toml.js'
import 'prismjs/components/prism-sql.js'
import 'prismjs/components/prism-diff.js'
import 'prismjs/components/prism-markdown.js'
import { memo, type ReactNode } from 'react'

const aliases: Record<string, string> = {
  zsh: 'bash', sh: 'bash', mjs: 'js', cjs: 'js', 'c++': 'cpp', kt: 'kotlin', kts: 'kotlin',
}

function render(token: Prism.TokenStream, i = 0): ReactNode {
  if (typeof token === 'string') return token
  if (Array.isArray(token)) return token.map(render)
  return <span key={i} className={'du-token-' + token.type}>{render(token.content)}</span>
}

export default memo(function Highlight({ text, language }: { text: string; language: string }) {
  const name = aliases[language] ?? language
  const grammar = Object.hasOwn(Prism.languages, name) && Prism.languages[name]
  return grammar && typeof grammar === 'object' ? render(Prism.tokenize(text, grammar)) : text
})
