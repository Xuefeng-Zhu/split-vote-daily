import {setTimeout as delay} from 'node:timers/promises'
import {redis} from '@devvit/web/server'
import type {T2} from '@devvit/web/shared'
import {
  type Community,
  DAY_MS,
  dayStart,
  leader,
  type Result,
  type ResultResponse,
  type StartResponse,
  shiftDate,
  type Totals,
  utcDate,
  type Winner,
} from '../shared/api.ts'
import {
  generatePuzzle,
  type Puzzle,
  replayTurns,
  scoreVote,
  seededRandom,
} from '../shared/puzzle.ts'

type Day = {version: 2 | 3; puzzle: Puzzle; yesterday: Winner}
type Player = {id: T2; name: string}
const dayKey = (date: string) => `sv:day:${date}`
const totalsKey = (date: string) => `${dayKey(date)}:totals`
const recentKey = (date: string) => `${dayKey(date)}:recent`
const winnerKey = (date: string) => `${dayKey(date)}:winner`
const attemptKey = (date: string, user: T2) => `sv:user:${user}:attempt:${date}`
const resultKey = (date: string, user: T2) => `sv:user:${user}:result:${date}`
const solvedKey = (user: T2) => `sv:user:${user}:solved`
export const shareKey = (date: string, user: T2) =>
  `sv:user:${user}:shared:${date}`

export const decode = <T>(raw: string | null | undefined): T | null =>
  raw ? JSON.parse(raw) : null

export class PlayError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function setIfMissing(
  key: string,
  value: string,
  expiration?: Date,
) {
  try {
    return Boolean(await redis.set(key, value, {nx: true, expiration}))
  } catch (error) {
    // Devvit 0.15 can report a lost NX claim as a Redis nil error.
    if (error instanceof Error && /redis: nil/i.test(error.message))
      return false
    throw error
  }
}

type Transaction = Awaited<ReturnType<typeof redis.watch>>

async function withWatch<T>(
  keys: string[],
  decide: () => Promise<{value: T; write?: (tx: Transaction) => Promise<void>}>,
): Promise<T> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const tx = await redis.watch(...keys)
    let queued = false
    let finished = false
    try {
      const {value, write} = await decide()
      if (!write) return value
      await tx.multi()
      queued = true
      await write(tx)
      const replies: unknown[] | null = await tx.exec()
      finished = true
      // Devvit can return [null] when a watched key changed.
      if (replies?.length && replies[0] != null) return value
    } finally {
      if (!finished) {
        if (queued) await tx.discard().catch(() => {})
        else await tx.unwatch().catch(() => {})
      }
    }
    await delay(12 * (attempt + 1) + Math.random() * 60)
  }
  throw new PlayError('The split is busy. Try again in a moment.', 503)
}

async function getTotals(date: string): Promise<Totals> {
  const hash = await redis.hGetAll(totalsKey(date))
  return {
    sunScore: Number(hash?.sunScore ?? 0),
    moonScore: Number(hash?.moonScore ?? 0),
    sunPlayers: Number(hash?.sunPlayers ?? 0),
    moonPlayers: Number(hash?.moonPlayers ?? 0),
  }
}

async function readSplit(date: string) {
  const [totals, recent] = await Promise.all([
    getTotals(date),
    redis.get(recentKey(date)),
  ])
  return {totals, recent: decode<Community['recent']>(recent) ?? []}
}

export async function settleDay(date: string): Promise<Winner> {
  const key = winnerKey(date)
  const saved = decode<Winner>(await redis.get(key))
  if (saved) return saved
  return withWatch([key, totalsKey(date)], async () => {
    const existing = decode<Winner>(await redis.get(key))
    if (existing) return {value: existing}
    const totals = await getTotals(date)
    const leading = leader(totals)
    const winner: Winner = {
      faction:
        leading ?? (seededRandom(`tiebreak/${date}`)() < 0.5 ? 'sun' : 'moon'),
      reason: leading
        ? 'score'
        : totals.sunPlayers + totals.moonPlayers
          ? 'tie'
          : 'quiet',
    }
    return {
      value: winner,
      write: async tx => {
        await tx.set(key, JSON.stringify(winner))
      },
    }
  })
}

export async function getCommunity(date: string): Promise<Community> {
  const winner = date < utcDate() ? await settleDay(date) : null
  return {...(await readSplit(date)), winner}
}

export const getDay = async (date: string) =>
  decode<Day>(await redis.get(dayKey(date)))

export async function ensureDay(date: string) {
  const existing = await getDay(date)
  if (existing?.version === 3) return
  const yesterday = await settleDay(shiftDate(date, -1))
  const day: Day = {
    version: 3,
    puzzle: generatePuzzle(
      date,
      yesterday.faction,
      yesterday.reason !== 'quiet',
    ),
    yesterday,
  }
  if (existing) await redis.set(dayKey(date), JSON.stringify(day))
  else await setIfMissing(dayKey(date), JSON.stringify(day))
}

export const getResult = async (date: string, user: T2) =>
  decode<Result>(await redis.get(resultKey(date, user)))

function readAttempt(raw: string | null | undefined) {
  return raw ? {startedAt: Number(raw), serverNow: Date.now()} : null
}

export async function getPlayer(date: string, user: T2) {
  const [rawResult, rawAttempt, shared] = await redis.mGet([
    resultKey(date, user),
    attemptKey(date, user),
    shareKey(date, user),
  ])
  const result = decode<Result>(rawResult)
  return {
    result,
    attempt: !result && date === utcDate() ? readAttempt(rawAttempt) : null,
    shared: shared === 'posted',
    streak: result?.streak ?? (await previousStreak(date, user)),
  }
}

async function previousStreak(date: string, user: T2) {
  const yesterday = shiftDate(date, -1)
  if ((await redis.zScore(solvedKey(user), yesterday)) === undefined) return 0
  // Each solved result already records the length of its streak.
  return (await getResult(yesterday, user))?.streak ?? 0
}

function ensureOpen(date: string) {
  if (date !== utcDate())
    throw new PlayError(
      'This split has closed. Open today’s puzzle to play.',
      409,
    )
}

export async function startAttempt(
  date: string,
  user: T2,
): Promise<StartResponse> {
  const existing = await getResult(date, user)
  if (existing) return {result: existing}
  ensureOpen(date)
  const key = attemptKey(date, user)
  const startedAt = Date.now()
  ensureOpen(date)
  // Keep the timestamp for the whole day so an expired run cannot restart.
  await setIfMissing(
    key,
    String(startedAt),
    new Date(dayStart(date) + 2 * DAY_MS),
  )
  const [savedResult, savedAttempt] = await redis.mGet([
    resultKey(date, user),
    key,
  ])
  const result = decode<Result>(savedResult)
  if (result) return {result}
  const attempt = readAttempt(savedAttempt)
  if (!attempt)
    throw new PlayError('Couldn’t start the circuit. Try again.', 503)
  ensureOpen(date)
  return {attempt}
}

function verifyRun(puzzle: Puzzle, input: unknown, elapsedMs: number) {
  let replay: ReturnType<typeof replayTurns>
  try {
    replay = replayTurns(puzzle, input)
  } catch (error) {
    throw new PlayError(
      error instanceof Error ? error.message : 'Invalid turns.',
      400,
    )
  }
  const moves = replay.turns.length
  if (elapsedMs >= puzzle.timeLimitMs)
    return {reason: 'time', moves, elapsedMs: puzzle.timeLimitMs} as const
  if (replay.faction)
    return {
      reason: 'solved',
      faction: replay.faction,
      moves,
      elapsedMs,
    } as const
  if (moves >= puzzle.moveLimit)
    return {reason: 'moves', moves, elapsedMs} as const
  throw new PlayError('The attempt is still in progress.', 409)
}

export async function submitResult(
  puzzle: Puzzle,
  player: Player,
  input: unknown,
  receivedAt: number,
) {
  const {date} = puzzle
  const receipt = resultKey(date, player.id)
  const winner = winnerKey(date)
  const existing = await getResult(date, player.id)
  if (existing) return {result: existing, community: await getCommunity(date)}
  ensureOpen(date)

  const attempt = readAttempt(await redis.get(attemptKey(date, player.id)))
  if (!attempt || receivedAt < attempt.startedAt)
    throw new PlayError('Start an attempt before submitting.', 409)

  const run = verifyRun(puzzle, input, receivedAt - attempt.startedAt)
  const priorStreak =
    run.reason === 'solved' ? await previousStreak(date, player.id) : 0

  return withWatch<ResultResponse>(
    [dayKey(date), winner, receipt, totalsKey(date)],
    async () => {
      const [saved, settled] = await redis.mGet([receipt, winner])
      const result = decode<Result>(saved)
      if (result) return {value: {result, community: await getCommunity(date)}}
      ensureOpen(date)
      if (settled) throw new PlayError('This split has closed.', 409)

      const split = await readSplit(date)
      const community: Community = {...split, winner: null}
      const {moves, elapsedMs} = run
      const base = {date, moves, elapsedMs}
      if (run.reason !== 'solved') {
        const failed: Result = {
          ...base,
          reason: run.reason,
          faction: null,
          score: 0,
          streak: 0,
          underdog: false,
          overtook: null,
        }
        return {
          value: {result: failed, community},
          write: async tx => {
            await tx.set(receipt, JSON.stringify(failed))
            ensureOpen(date)
          },
        }
      }

      const {faction} = run
      const previousLeader = leader(split.totals)
      const underdog = previousLeader !== null && previousLeader !== faction
      const score = scoreVote(faction, moves, elapsedMs, underdog)
      const scoreField = `${faction}Score` as const
      const countField = `${faction}Players` as const
      community.totals[scoreField] += score
      community.totals[countField]++
      community.recent = [
        {username: player.name, faction, score},
        ...split.recent,
      ].slice(0, 5)
      const voted: Result = {
        ...base,
        reason: 'solved',
        faction,
        score,
        underdog,
        streak: priorStreak + 1,
        overtook:
          underdog && leader(community.totals) === faction
            ? previousLeader
            : null,
      }
      return {
        value: {result: voted, community},
        write: async tx => {
          await tx.set(receipt, JSON.stringify(voted))
          await tx.hIncrBy(totalsKey(date), scoreField, score)
          await tx.hIncrBy(totalsKey(date), countField, 1)
          await tx.set(recentKey(date), JSON.stringify(community.recent))
          await tx.zAdd(solvedKey(player.id), {
            member: date,
            score: dayStart(date),
          })
          ensureOpen(date)
        },
      }
    },
  )
}

/** Reads a day, regenerating a stored older version once (e.g. after a rules change). */
export async function currentDay(date: string) {
  const day = await getDay(date)
  if (!day || day.version === 3) return day
  await ensureDay(date)
  return getDay(date)
}
