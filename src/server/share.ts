import {context, reddit, redis} from '@devvit/web/server'
import type {T1, T2, T3} from '@devvit/web/shared'
import {type ShareResponse, shareText} from '../shared/api.ts'
import {getResult, setIfMissing, shareKey} from './db.ts'

const prompt =
  'Share your spoiler-free Split Vote result by replying to this comment.'

async function scoreThread(postId: T3) {
  const key = `sv:post:${postId}:score-thread`
  const stored = await redis.get(key)
  if (stored?.startsWith('t1_')) return stored as T1
  if (!(await setIfMissing(`${key}:lock`, '1', new Date(Date.now() + 45_000))))
    return null

  // Reuse the prompt if a previous request published it before saving its ID.
  const comments = await reddit
    .getComments({postId, limit: 100, depth: 1})
    .all()
  const thread =
    comments.find(
      comment =>
        comment.parentId === postId &&
        comment.body === prompt &&
        comment.authorName.toLowerCase() === context.appSlug.toLowerCase(),
    ) ?? (await reddit.submitComment({id: postId, text: prompt, runAs: 'APP'}))
  if (!thread.stickied) await thread.distinguish(true)
  await redis.set(key, thread.id)
  return thread.id
}

export async function postReceipt(
  date: string,
  postId: T3,
  userId: T2,
  username?: string,
): Promise<ShareResponse> {
  const result = await getResult(date, userId)
  if (!result) return {status: 'copy'}

  const key = shareKey(date, userId)
  if (!(await setIfMissing(key, 'posting', new Date(Date.now() + 45_000))))
    return {status: (await redis.get(key)) === 'posted' ? 'posted' : 'copy'}

  let posted = false
  try {
    const thread = await scoreThread(postId)
    if (!thread) return {status: 'copy'}
    const comment = await reddit.submitComment({
      id: thread,
      text: shareText(result),
      runAs: 'USER',
    })
    const matches = comment.authorId
      ? comment.authorId === userId
      : username && comment.authorName.toLowerCase() === username.toLowerCase()
    if (!matches) {
      // Reddit can fall back to the app account in unapproved builds.
      await comment.delete()
      return {status: 'copy'}
    }
    posted = true
    await redis.set(key, 'posted')
    return {status: 'posted'}
  } catch (error) {
    console.error('Could not post a Split Vote result', {postId, error})
    return {status: posted ? 'posted' : 'copy'}
  } finally {
    if (!posted) await redis.del(key).catch(() => {})
  }
}
