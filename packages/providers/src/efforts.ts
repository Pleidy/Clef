const ranks = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']

// Only rank known wire values. Keep vendor-specific labels in their own slots.
export function orderedEfforts(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const levels = [...new Set(input.filter((v): v is string => typeof v === 'string' && !!v.trim()))]
  const rank = (v: string) => ranks.indexOf(v.toLowerCase())
  const known = levels.filter(v => rank(v) >= 0).sort((a, b) => rank(a) - rank(b))
  let next = 0
  return levels.map(v => rank(v) < 0 ? v : known[next++]!)
}
