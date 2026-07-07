// Queue: prioritization + assignment.

const TEAMS: Record<string, string[]> = {
  printer: ['Anna', 'Bo'],
  login: ['Cille'],
  network: ['Dan', 'Eva'],
}
const DEFAULT_TEAM = ['Frank']

const SLA_MINUTES: Record<'high' | 'normal', number> = { high: 60, normal: 480 }

export function prioritize(t: { description: string; affectedScope: string }): 'high' | 'normal' {
  if (t.affectedScope === 'all') return 'high'
  if (/not working|down|cannot|can't/i.test(t.description) && t.affectedScope === 'team') return 'high'
  return 'normal'
}

export function slaFor(priority: 'high' | 'normal'): number {
  return SLA_MINUTES[priority]
}

// Round-robin state per *team*, not one shared global counter - otherwise
// assigning a ticket in one category advances the rotation of every other
// category too, causing uneven/skipped assignment across categories.
const _rrByTeam = new Map<string, number>()

export function assign(category: string): string {
  const team = TEAMS[category] ?? DEFAULT_TEAM
  const key = team.join(',')
  const idx = _rrByTeam.get(key) ?? 0
  _rrByTeam.set(key, idx + 1)
  return team[idx % team.length]
}
