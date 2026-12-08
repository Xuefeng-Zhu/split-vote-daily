import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import type {AddressInfo} from 'node:net'
import {after, afterEach, before, beforeEach, mock, test} from 'node:test'
import {type Context, reddit, redis, runWithContext} from '@devvit/web/server'
import type {T2, T3} from '@devvit/web/shared'
import {
  type Community,
  dayStart,
  Endpoint,
  type Preview,
  type ResultResponse,
  type StartResponse,
  shareText,
  type Today,
  type Winner,
} from '../shared/api.ts'
import {ROUTES, seededRandom} from '../shared/puzzle.ts'
import {solve} from '../test/solve.ts'
import {onReq} from './server.ts'

const date = '2026-12-08'
const tomorrow = '2026-12-09'
const midnight = dayStart(tomorrow)
const users = {alice: 'Alice', bob: 'Bob', charlie: 'Charlie'}
type User = keyof typeof users
const keys = new Map<string, string>()
const hashes = new Map<string, Record<string, string>>()
const scores = new Map<string, Map<string, number>>()
const revisions = new Map<string, number>()
const expirations = new Map<string, number>()
const comments: Parameters<typeof reddit.submitComment>[0][] = []

function publication(
  options: Parameters<typeof reddit.submitCustomPost>[0],
  number: number,
) {
  const id: T3 = `t3_split${number}`
  return {
    title: options.title,
    options,
    authorName: 'split-vote-daily',
    id,
    url: `https://www.reddit.com/r/circuits/comments/split${number}/`,
    getPostData: async () => options.postData,
  }
}

const posts: ReturnType<typeof publication>[] = []
let conflictCount = 0
let overlap = false
let releaseCommit: (() => void) | undefined
let commentAsApp = false
let deleted = 0
let stickied = 0

function mark(key: string) {
  revisions.set(key, (revisions.get(key) ?? 0) + 1)
}

function write(key: string, value: string) {
  keys.set(key, value)
  expirations.delete(key)
  mark(key)
}

function get(key: string) {
  const expiry = expirations.get(key)
  if (expiry !== undefined && expiry <= Date.now()) {
    expirations.delete(key)
    keys.delete(key)
    mark(key)
  }
  return keys.get(key)
}

const server = createServer(async (req, rsp) => {
  const candidate = req.headers['x-user']
  const user =
    typeof candidate === 'string' && candidate in users
      ? (candidate as User)
      : undefined
  const post = posts[Number(req.headers['x-post'] ?? 0)]
  const context: Context = {
    appName: 'split-vote-daily',
    appSlug: 'split-vote-daily',
    appVersion: '0.0.0',
    subredditId: 't5_circuits',
    subredditName: 'circuits',
    postId: post?.id,
    postData: post?.options.postData,
    userId: user ? `t2_${user}` : undefined,
    username: user && users[user],
    commentId: undefined,
    loid: undefined,
    snoovatar: undefined,
    metadata: {},
  }
  await runWithContext(context, () => onReq(req, rsp))
})

let origin: string

before(async () => {
  mock.method(redis, 'get', async (key: string) => get(key))
  mock.method(redis, 'mGet', async (names: string[]) =>
    names.map(key => get(key) ?? null),
  )
  mock.method(
    redis,
    'set',
    async (
      key: string,
      value: string,
      options?: {nx?: boolean; expiration?: Date},
    ) => {
      if (options?.nx && get(key) !== undefined) throw new Error('redis: nil')
      write(key, value)
      if (options?.expiration)
        expirations.set(key, options.expiration.getTime())
      return 'OK'
    },
  )
  mock.method(redis, 'del', async (key: string) => {
    keys.delete(key)
    expirations.delete(key)
    mark(key)
  })
  mock.method(redis, 'hGetAll', async (key: string) => ({...hashes.get(key)}))
  mock.method(redis, 'zScore', async (key: string, member: string) =>
    scores.get(key)?.get(member),
  )
  mock.method(redis, 'watch', async (...names: string[]) => {
    const expected = names.map(key => revisions.get(key))
    const pending: (() => unknown)[] = []
    return {
      async multi() {},
      async set(key: string, value: string) {
        pending.push(() => {
          write(key, value)
          return 'OK'
        })
      },
      async hIncrBy(key: string, field: string, value: number) {
        pending.push(() => {
          const hash = hashes.get(key) ?? {}
          const next = Number(hash[field] ?? 0) + value
          hash[field] = String(next)
          hashes.set(key, hash)
          mark(key)
          return next
        })
      },
      async zAdd(
        key: string,
        {member, score}: {member: string; score: number},
      ) {
        pending.push(() => {
          const set = scores.get(key) ?? new Map()
          set.set(member, score)
          scores.set(key, set)
          mark(key)
          return 1
        })
      },
      async exec() {
        if (overlap) {
          if (releaseCommit) {
            overlap = false
            releaseCommit()
            releaseCommit = undefined
          } else {
            await new Promise<void>(resolve => {
              releaseCommit = resolve
            })
          }
        }
        if (
          !names.every((key, index) => revisions.get(key) === expected[index])
        ) {
          conflictCount++
          return [null]
        }
        return pending.map(command => command())
      },
      async unwatch() {},
      async discard() {},
    }
  })
  mock.method(
    reddit,
    'submitCustomPost',
    async (options: Parameters<typeof reddit.submitCustomPost>[0]) => {
      const post = publication(options, posts.length + 1)
      posts.push(post)
      return post
    },
  )
  mock.method(reddit, 'getNewPosts', () => ({all: async () => posts}))
  mock.method(reddit, 'getComments', () => ({all: async () => []}))
  mock.method(
    reddit,
    'submitComment',
    async (options: Parameters<typeof reddit.submitComment>[0]) => {
      comments.push(options)
      if (options.runAs === 'APP')
        return {
          id: 't1_prompt',
          distinguish: async (sticky: boolean) => {
            stickied += Number(sticky)
          },
        }
      const authorId: T2 = commentAsApp ? 't2_app' : 't2_alice'
      return {
        authorId,
        delete: async () => {
          deleted++
        },
      }
    },
  )
  mock.method(reddit, 'subscribeToCurrentSubreddit', async () => {})
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  mock.restoreAll()
  await new Promise<void>((resolve, reject) =>
    server.close(error => (error ? reject(error) : resolve())),
  )
})

beforeEach(() => {
  mock.timers.enable({apis: ['Date'], now: new Date(`${date}T10:00:00Z`)})
  for (const map of [keys, hashes, scores, revisions, expirations]) map.clear()
  posts.length = 0
  comments.length = 0
  conflictCount = 0
  overlap = false
  releaseCommit = undefined
  commentAsApp = false
  deleted = 0
  stickied = 0
})

afterEach(() => mock.timers.reset())

type Options = {user?: User; post?: number; body?: unknown; method?: 'POST'}

function request(path: string, {user, post, body, method}: Options = {}) {
  const headers = new Headers()
  if (user) headers.set('x-user', user)
  if (post !== undefined) headers.set('x-post', String(post))
  if (body !== undefined) headers.set('content-type', 'application/json')
  return fetch(`${origin}${path}`, {
    headers,
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function response<T>(path: string, options?: Options): Promise<T> {
  const reply = await request(path, options)
  const body = await reply.json()
  assert.equal(reply.status, 200, JSON.stringify(body))
  return body
}

const install = () => response(Endpoint.Install, {method: 'POST'})
const start = (user: User, post = 0) =>
  response<StartResponse>(Endpoint.Attempt, {method: 'POST', user, post})
const submit = (user: User, turns: number[], post = 0) =>
  response<ResultResponse>(Endpoint.Result, {
    method: 'POST',
    user,
    post,
    body: {turns, faction: 'moon', score: 9000, elapsedMs: 0, date: tomorrow},
  })

test('install, cron, and moderator menu publish one post per UTC day and reconcile a pending record', async () => {
  await Promise.all([install(), response(Endpoint.NewPost, {method: 'POST'})])
  assert.equal(posts.length, 1)
  assert.equal(posts[0]?.title, 'Split Vote #1 — Tue Dec 8')
  assert.deepEqual(posts[0]?.options.postData, {date})
  assert.ok(get(`sv:day:${date}`))
  const preview = await response<Preview>(Endpoint.Preview)
  assert.equal(preview.yesterday.reason, 'quiet')
  assert.deepEqual(preview.community, {
    winner: null,
    recent: [],
    totals: {
      sunScore: 0,
      moonScore: 0,
      sunPlayers: 0,
      moonPlayers: 0,
    },
  })

  write(`sv:day:${date}:post`, '{"pending":true}')
  mock.timers.tick(46_000)
  const recovered = await response<{navigateTo: string}>(Endpoint.NewPost, {
    method: 'POST',
  })
  assert.equal(recovered.navigateTo, posts[0]?.url)
  assert.equal(posts.length, 1)

  mock.timers.setTime(midnight)
  await response(Endpoint.Daily, {method: 'POST'})
  assert.equal(posts[1]?.title, 'Split Vote #2 — Wed Dec 9')
  const old = await response<Today>(`${Endpoint.Today}?date=${tomorrow}`)
  const next = await response<Today>(Endpoint.Today, {post: 1})
  const quiet: Winner = {
    faction: seededRandom(`tiebreak/${date}`)() < 0.5 ? 'sun' : 'moon',
    reason: 'quiet',
  }
  assert.equal(old.puzzle.date, date)
  assert.equal(old.todayUrl, posts[1]?.url)
  assert.deepEqual(old.community.winner, quiet)
  assert.deepEqual(next.yesterday, quiet)
  assert.equal(next.puzzle.yesterdayWinner, quiet.faction)
  assert.equal(
    (await request(Endpoint.Attempt, {method: 'POST', user: 'alice'})).status,
    409,
  )
})

test('one fixed server clock per player and day, including simultaneous starts', async () => {
  await install()
  assert.equal((await response<Today>(Endpoint.Today)).signedIn, false)
  assert.equal((await request(Endpoint.Attempt, {method: 'POST'})).status, 401)
  assert.equal((await request(Endpoint.Result, {method: 'POST'})).status, 401)
  assert.equal(
    (
      await request(Endpoint.Result, {
        method: 'POST',
        user: 'alice',
        body: {turns: []},
      })
    ).status,
    409,
  )
  const starts = await Promise.all([start('alice'), start('alice')])
  assert.deepEqual(starts[0], starts[1])
  assert.ok(starts[0] && 'attempt' in starts[0])
  mock.timers.tick(45_000)
  const again = await start('alice')
  assert.ok('attempt' in again)
  assert.equal(again.attempt.startedAt, starts[0].attempt.startedAt)
  const today = await response<Today>(Endpoint.Today, {user: 'alice'})
  const saved = await submit('alice', solve(today.puzzle, 'moon').turns)
  assert.equal(saved.result.reason, 'time')
  assert.equal(saved.result.score, 0)
  assert.equal(saved.result.elapsedMs, 45_000)
  assert.equal(saved.result.streak, 0)
  assert.deepEqual(await start('alice'), {result: saved.result})
  assert.deepEqual(saved.community.recent, [])
})

test('using all turns without a gate locks the attempt with no vote', async () => {
  await install()
  const {puzzle} = await response<Today>(Endpoint.Today)
  await start('alice')
  const turns = Array.from({length: puzzle.moveLimit}, () => puzzle.source)
  const saved = await submit('alice', turns)
  assert.equal(saved.result.reason, 'moves')
  assert.equal(saved.result.moves, 9)
  assert.equal(saved.result.score, 0)
  assert.equal(saved.result.streak, 0)
  assert.equal(
    saved.community.totals.sunPlayers + saved.community.totals.moonPlayers,
    0,
  )
  assert.deepEqual(await start('alice'), {result: saved.result})
})

test('replay uses server time, rolls up real votes, and returns saved receipts on duplicate submits', async () => {
  await install()
  const {puzzle} = await response<Today>(Endpoint.Today)
  const {turns} = solve(puzzle, 'sun')
  await start('alice')
  assert.equal(
    (
      await request(Endpoint.Result, {
        method: 'POST',
        user: 'alice',
        body: {turns: [...turns, puzzle.source]},
      })
    ).status,
    400,
  )
  assert.equal(
    (
      await request(Endpoint.Result, {
        method: 'POST',
        user: 'alice',
        body: {turns: []},
      })
    ).status,
    409,
  )
  mock.timers.tick(12_001)
  overlap = true
  const [first, duplicate] = await Promise.all([
    submit('alice', turns),
    submit('alice', turns),
  ])
  const points = 1200 - turns.length * 45 - 13 * 6
  assert.equal(first.result.score, points)
  assert.equal(first.result.faction, 'sun')
  assert.equal(first.result.underdog, false)
  assert.equal(first.result.streak, 1)
  assert.deepEqual(first.result, duplicate.result)
  assert.equal(conflictCount, 1)
  assert.equal(first.community.totals.sunPlayers, 1)
  assert.deepEqual(first.community.recent, [
    {username: 'Alice', faction: 'sun', score: points},
  ])
  const retried = await response<ResultResponse>(Endpoint.Result, {
    method: 'POST',
    user: 'alice',
    body: {malformed: true},
  })
  assert.deepEqual(retried, first)

  mock.timers.setTime(midnight)
  await response(Endpoint.Daily, {method: 'POST'})
  const following = await response<Today>(Endpoint.Today, {
    user: 'alice',
    post: 1,
  })
  assert.equal(following.puzzle.yesterdayWinner, 'sun')
  assert.equal(following.streak, 1)
  assert.deepEqual(await start('alice'), {result: first.result})
  await start('alice', 1)
  assert.equal(
    (await submit('alice', solve(following.puzzle, 'moon').turns, 1)).result
      .streak,
    2,
  )
})

test('concurrent votes recompute the underdog and lead flip against the committed totals', async () => {
  await install()
  const {puzzle} = await response<Today>(Endpoint.Today)
  const sunTurns = solve(puzzle, 'sun').turns
  const moonTurns = solve(puzzle, 'moon').turns
  await start('alice')
  await start('bob')
  await start('charlie')
  const first = await submit('alice', sunTurns)
  mock.timers.tick(9_001)

  overlap = true
  const votes = await Promise.all([
    submit('bob', moonTurns),
    submit('charlie', moonTurns),
  ])
  assert.equal(conflictCount, 1)
  const flippers = votes.filter(({result}) => result.overtook === 'sun')
  assert.equal(flippers.length, 1)
  const base = 1200 - moonTurns.length * 45 - 10 * 6
  assert.equal(
    flippers[0]?.result.score,
    Math.round(base * ROUTES.moon.multiplier * 1.5),
  )
  assert.equal(votes.filter(({result}) => result.underdog).length, 1)
  const combined = votes.reduce((sum, {result}) => sum + result.score, 0)
  const split = await response<Community>(Endpoint.Community)
  assert.deepEqual(split.totals, {
    sunScore: first.result.score,
    moonScore: combined,
    sunPlayers: 1,
    moonPlayers: 2,
  })
  assert.deepEqual(
    new Set(split.recent.map(vote => vote.username)),
    new Set(['Alice', 'Bob', 'Charlie']),
  )
  mock.timers.setTime(midnight)
  await response(Endpoint.Daily, {method: 'POST'})
  assert.equal(
    (await response<Today>(Endpoint.Today, {post: 1})).puzzle.yesterdayWinner,
    'moon',
  )
})

test('a nonzero tie is settled reproducibly and labeled separately from a quiet day', async () => {
  await install()
  hashes.set(`sv:day:${date}:totals`, {
    sunScore: '900',
    moonScore: '900',
    sunPlayers: '1',
    moonPlayers: '1',
  })
  mock.timers.setTime(midnight)
  const first = await response<Community>(Endpoint.Community)
  await response(Endpoint.Daily, {method: 'POST'})
  const next = await response<Preview>(Endpoint.Preview, {post: 1})
  assert.equal(first.winner?.reason, 'tie')
  assert.deepEqual(next.yesterday, first.winner)
})

test('sharing uses the stored spoiler-free result and falls back if Reddit uses the app account', async () => {
  await install()
  const {puzzle} = await response<Today>(Endpoint.Today)
  await start('alice')
  const {result} = await submit('alice', solve(puzzle, 'sun').turns)
  const options = {method: 'POST', user: 'alice'} as const
  commentAsApp = true
  assert.deepEqual(await response(Endpoint.Share, options), {status: 'copy'})
  assert.equal(deleted, 1)
  commentAsApp = false
  assert.deepEqual(await response(Endpoint.Share, options), {status: 'posted'})
  assert.deepEqual(await response(Endpoint.Share, options), {status: 'posted'})
  assert.equal(comments.length, 3)
  assert.equal(stickied, 1)
  assert.equal(comments[0]?.id, posts[0]?.id)
  assert.equal(comments[0]?.runAs, 'APP')
  assert.deepEqual(comments[2], {
    id: 't1_prompt',
    text: shareText(result),
    runAs: 'USER',
  })
  assert.match(
    comments[2]?.text ?? '',
    /Sun · .* pts\n\d moves? · 0s · 1-day streak/,
  )
  assert.deepEqual(await response(Endpoint.Join, options), {joined: true})
})
