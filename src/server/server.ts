import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, reddit} from '@devvit/web/server'
import type {TriggerResponse, UiResponse} from '@devvit/web/shared'
import {
  dayStart,
  Endpoint,
  type ErrorResponse,
  type JoinResponse,
  type Preview,
  type Today,
  utcDate,
} from '../shared/api.ts'
import {
  currentDay,
  getCommunity,
  getPlayer,
  getResult,
  PlayError,
  startAttempt,
  submitResult,
} from './db.ts'
import {createDailyPost, getDailyPost} from './posts.ts'
import {postReceipt} from './share.ts'

export async function onReq(
  req: IncomingMessage,
  rsp: ServerResponse,
): Promise<void> {
  try {
    await route(req, rsp)
  } catch (error) {
    if (error instanceof PlayError)
      return fail(rsp, error.status, error.message)
    console.error('Split Vote request failed', {
      method: req.method,
      url: req.url,
      error,
    })
    if (!rsp.headersSent)
      fail(rsp, 500, 'Split Vote is temporarily unavailable.')
  }
}

async function route(req: IncomingMessage, rsp: ServerResponse) {
  const path = req.url?.split('?', 1)[0]
  const {postId, postData, userId, username, subredditName} = context
  const endpoint = `${req.method} ${path}`
  switch (endpoint) {
    case `POST ${Endpoint.NewPost}`: {
      const post = await createDailyPost()
      return writeJson<UiResponse>(
        rsp,
        post
          ? {
              showToast: {
                text: 'Today’s Split Vote is open.',
                appearance: 'success',
              },
              navigateTo: post.url,
            }
          : {
              showToast: {
                text: 'Today’s Split Vote is opening. Try again in a moment.',
              },
            },
      )
    }
    case `POST ${Endpoint.Install}`:
    case `POST ${Endpoint.Daily}`:
      await createDailyPost()
      return writeJson<TriggerResponse>(rsp, {})
  }

  const date = postData?.date
  if (
    !postId ||
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    date < '0001-01-02' ||
    !Number.isFinite(dayStart(date)) ||
    utcDate(dayStart(date)) !== date
  )
    return fail(rsp, 404, 'Split Vote post not found.')
  if (endpoint === `POST ${Endpoint.Result}`) {
    if (!userId) return fail(rsp, 401, 'Log in to play.')
    const input = await readTurns(req).catch((error: unknown) => ({error}))
    const receivedAt = Date.now()
    const existing = await getResult(date, userId)
    if (existing)
      return writeJson(rsp, {
        result: existing,
        community: await getCommunity(date),
      })
    if ('error' in input) throw input.error
    const day = await currentDay(date)
    if (!day) return fail(rsp, 404, 'Split Vote puzzle not found.')
    const name = username || (await reddit.getCurrentUsername())
    if (!name)
      return fail(
        rsp,
        401,
        'Couldn’t confirm your Reddit username. Log in again.',
      )
    return writeJson(
      rsp,
      await submitResult(
        day.puzzle,
        {id: userId, name},
        input.turns,
        receivedAt,
      ),
    )
  }
  const day = await currentDay(date)
  if (!day) return fail(rsp, 404, 'Split Vote puzzle not found.')

  switch (endpoint) {
    case `GET ${Endpoint.Preview}`:
    case `GET ${Endpoint.Today}`: {
      const [community, todayPost] = await Promise.all([
        getCommunity(date),
        date < utcDate() ? getDailyPost(utcDate()) : null,
      ])
      const preview = {
        date,
        community,
        yesterday: day.yesterday,
        signedIn: Boolean(userId),
        todayUrl: todayPost?.url ?? null,
      }
      if (path === Endpoint.Preview) {
        const result = userId && (await getResult(date, userId))
        return writeJson<Preview>(rsp, {...preview, played: Boolean(result)})
      }
      const player = userId
        ? await getPlayer(date, userId)
        : {result: null, streak: 0, shared: false, attempt: null}
      return writeJson<Today>(rsp, {
        ...preview,
        ...player,
        played: Boolean(player.result),
        puzzle: day.puzzle,
        subredditName,
      })
    }
    case `GET ${Endpoint.Community}`:
      return writeJson(rsp, await getCommunity(date))
    case `POST ${Endpoint.Attempt}`:
      if (!userId) return fail(rsp, 401, 'Log in to play.')
      return writeJson(rsp, await startAttempt(date, userId))
    case `POST ${Endpoint.Share}`:
      if (!userId) return fail(rsp, 401, 'Log in to post your result.')
      return writeJson(rsp, await postReceipt(date, postId, userId, username))
    case `POST ${Endpoint.Join}`: {
      if (!userId) return fail(rsp, 401, 'Log in to join.')
      const joined = await reddit.subscribeToCurrentSubreddit().then(
        () => true,
        () => false,
      )
      return writeJson<JoinResponse>(rsp, {joined})
    }
    default:
      return fail(rsp, 404, 'Not found.')
  }
}

async function readTurns(req: IncomingMessage): Promise<{turns: unknown}> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes <= 1024) chunks.push(chunk)
  }
  if (bytes > 1024) throw new PlayError('Turn sequence is too large.', 413)
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString())
    if (body && typeof body === 'object' && 'turns' in body)
      return {turns: body.turns}
  } catch {
    // The same error covers malformed JSON and a missing turn sequence.
  }
  throw new PlayError('Send a turn sequence.', 400)
}

function fail(rsp: ServerResponse, status: number, error: string) {
  writeJson<ErrorResponse>(rsp, {error}, status)
}

function writeJson<T>(rsp: ServerResponse, json: T, status = 200): void {
  const body = JSON.stringify(json)
  rsp.writeHead(status, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  })
  rsp.end(body)
}
