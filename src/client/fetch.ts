import {
  type Community,
  Endpoint,
  type ErrorResponse,
  type JoinResponse,
  type Preview,
  type ResultResponse,
  type ShareResponse,
  type StartResponse,
  type Today,
} from '../shared/api.ts'

export class RequestError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options)
  if (!response.ok) {
    const problem = (await response
      .json()
      .catch(() => null)) as ErrorResponse | null
    throw new RequestError(
      response.status,
      problem?.error ?? 'Try again in a moment.',
    )
  }
  return response.json() as Promise<T>
}

export const getPreview = () => request<Preview>(Endpoint.Preview)
export const getToday = () => request<Today>(Endpoint.Today)
export const getCommunity = () => request<Community>(Endpoint.Community)
export const startAttempt = () =>
  request<StartResponse>(Endpoint.Attempt, {method: 'POST'})
export const postResultComment = () =>
  request<ShareResponse>(Endpoint.Share, {method: 'POST'})
export const joinSubreddit = () =>
  request<JoinResponse>(Endpoint.Join, {method: 'POST'})
export const submitResult = (turns: number[]) =>
  request<ResultResponse>(Endpoint.Result, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({turns}),
  })
