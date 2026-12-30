export function fileUrl(absolute: string) {
  return 'file://' + absolute.split('/').map(encodeURIComponent).join('/')
}

export function turnFile(workspace: string, path: string, root = workspace) {
  const url = new URL(fileUrl(path.startsWith('/') ? path : root.replace(/\/$/, '') + '/' + path))
  const absolute = decodeURIComponent(url.pathname)
  const prefix = workspace.replace(/\/?$/, '/')
  const relative = absolute.startsWith(prefix) ? absolute.slice(prefix.length) : undefined
  return { absolute, relative, href: url.href }
}

// Only explicit Markdown destinations get this fallback. Code spans still
// require an exact artifact or an unambiguous filename.
export function projectLink(workspace: string, token: string) {
  if (!workspace.startsWith('/') || !token || /^(?:[a-z][\w+.-]*:|\/\/|#|\?)/i.test(token)) return
  const raw = token.split(/[?#]/)[0]
  try {
    const path=decodeURIComponent(raw)
    if (!path || path.startsWith('//')) return
    for (const char of path) if (char==='\\' || char.charCodeAt(0)<32) return
    const file=turnFile(workspace,path)
    if (!file.relative) return
    const line=/(?:#L|\?line=)(\d+)(?:-L?\d+)?$/i.exec(token)?.[1]
    return file.href+(line ? '#L'+line : '')
  } catch { return }
}

export function fileResolver(workspace: string, root: string, files: readonly { path: string }[], images: readonly { localPath?: string }[] = []) {
  const paths = new Map<string, string>()
  const names = new Map<string, string | undefined>()
  function add(path: string, base: string) {
    const { absolute, relative, href } = turnFile(workspace, path, base)
    paths.set(path.replace(/^\.\//, ''), href)
    if (relative) paths.set(relative, href)
    const name = absolute.split('/').at(-1)!
    names.set(name, names.has(name) && names.get(name) !== href ? undefined : href)
  }
  for (const file of files) add(file.path, root)
  for (const image of images) if (image.localPath) add(image.localPath, workspace)
  return (token: string, explicit=false) => {
    if (explicit) {
      if (!token.includes('/') && names.has(token)) return names.get(token)
      return projectLink(workspace,token)
    }
    const path = token.replace(/^\.\//, '')
    return token.startsWith('./') || path.includes('/') ? paths.get(path) ?? names.get(path) : names.get(path)
  }
}
