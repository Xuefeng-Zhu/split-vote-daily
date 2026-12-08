import type {Faction, Puzzle} from './puzzle.ts'

export const Endpoint = {
  Today: '/api/today',
  Preview: '/api/preview',
  Community: '/api/community',
  Attempt: '/api/attempt',
  Result: '/api/result',
  Share: '/api/share',
  Join: '/api/join',
  NewPost: '/internal/on/menu/new-post',
  Install: '/internal/on/app/install',
  Daily: '/internal/scheduler/daily-post',
} as const

export const DAY_MS = 86_400_000
export const dayStart = (date: string) => Date.parse(date)
export const utcDate = (timestamp = Date.now()) =>
  new Date(timestamp).toISOString().slice(0, 10)
export const shiftDate = (date: string, days: number) =>
  utcDate(dayStart(date) + days * DAY_MS)

export const factionName = {sun: 'Sun', moon: 'Moon'}
export const number = new Intl.NumberFormat('en-US')

export type Totals = {
  sunScore: number
  moonScore: number
  sunPlayers: number
  moonPlayers: number
}
export type Winner = {faction: Faction; reason: 'score' | 'tie' | 'quiet'}
export type RecentVote = {username: string; faction: Faction; score: number}
export type Community = {
  totals: Totals
  recent: RecentVote[]
  winner: Winner | null
}
export type Preview = {
  date: string
  community: Community
  yesterday: Winner
  signedIn: boolean
  played: boolean
  todayUrl: string | null
}

export type Result = {
  date: string
  moves: number
  elapsedMs: number
  streak: number
} & (
  | {
      reason: 'solved'
      faction: Faction
      score: number
      underdog: boolean
      overtook: Faction | null
    }
  | {
      reason: 'time' | 'moves'
      faction: null
      score: 0
      underdog: false
      overtook: null
    }
)
export type Today = Preview & {
  puzzle: Puzzle
  result: Result | null
  streak: number
  shared: boolean
  subredditName: string
  attempt: Attempt | null
}
export type Attempt = {startedAt: number; serverNow: number}
export type StartResponse = {result: Result} | {attempt: Attempt}
export type ResultResponse = {result: Result; community: Community}
export type ShareResponse = {status: 'posted' | 'copy'}
export type JoinResponse = {joined: boolean}
export type ErrorResponse = {error: string}

export function leader({sunScore, moonScore}: Totals): Faction | null {
  if (sunScore === moonScore) return null
  return sunScore > moonScore ? 'sun' : 'moon'
}

export function shareText(result: Result) {
  const summary = result.faction
    ? `${result.faction === 'sun' ? '☀️' : '🌙'} ${factionName[result.faction]} · ${number.format(result.score)} pts`
    : '⚡ Circuit unlit · 0 pts'
  const seconds = Math.ceil(result.elapsedMs / 1000)
  return `Split Vote · ${result.date}\n${summary}\n${result.moves} ${result.moves === 1 ? 'move' : 'moves'} · ${seconds}s · ${result.streak}-day streak`
}
