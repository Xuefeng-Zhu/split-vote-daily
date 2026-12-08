import {context, reddit, redis} from '@devvit/web/server'
import type {T3} from '@devvit/web/shared'
import {DAY_MS, dayStart, utcDate} from '../shared/api.ts'
import {decode, ensureDay, setIfMissing} from './db.ts'

type DailyPost = {id: T3; url: string}
type Publication = DailyPost | {pending: true}

const firstDateKey = 'sv:first-date'
const publicationKey = (date: string) => `sv:day:${date}:post`
const titleFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
})

async function getPublication(date: string) {
  return decode<Publication>(await redis.get(publicationKey(date)))
}

export async function getDailyPost(date: string): Promise<DailyPost | null> {
  const publication = await getPublication(date)
  return publication && 'id' in publication ? publication : null
}

export async function createDailyPost(
  date = utcDate(),
): Promise<DailyPost | null> {
  const existing = await getDailyPost(date)
  if (existing) return existing

  const key = publicationKey(date)
  // Keep the lease beyond the request lifetime so a retry can reconcile a completed submission.
  if (!(await setIfMissing(`${key}:lock`, '1', new Date(Date.now() + 45_000))))
    return getDailyPost(date)

  const pending = await getPublication(date)
  if (pending && 'id' in pending) return pending

  await ensureDay(date)
  await setIfMissing(firstDateKey, date)
  const firstDate = await redis.get(firstDateKey)
  if (!firstDate) throw new Error('The first Split Vote date is missing.')
  const edition = (dayStart(date) - dayStart(firstDate)) / DAY_MS + 1
  const title = `Split Vote #${edition} — ${titleFormat.format(dayStart(date)).replace(',', '')}`
  const {appSlug, subredditName} = context

  let post: DailyPost | undefined
  if (pending) {
    const recent = await reddit.getNewPosts({subredditName, limit: 100}).all()
    for (const candidate of recent) {
      if (
        candidate.title !== title ||
        candidate.authorName.toLowerCase() !== appSlug.toLowerCase()
      )
        continue
      if ((await candidate.getPostData())?.date !== date) continue
      post = {id: candidate.id, url: candidate.url}
      break
    }
  }
  if (!post) {
    await redis.set(key, JSON.stringify({pending: true} satisfies Publication))
    const created = await reddit.submitCustomPost({
      subredditName,
      runAs: 'APP',
      entry: 'default',
      title,
      postData: {date},
      textFallback: {
        text: 'Turn tiles to light Sun or Moon. Your vote helps decide tomorrow’s circuit.',
      },
    })
    post = {id: created.id, url: created.url}
  }
  await redis.set(key, JSON.stringify(post))
  return post
}
