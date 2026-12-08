import {
  navigateTo,
  requestExpandedMode,
  showLoginPrompt,
} from '@devvit/web/client'
import {dayStart, type Preview} from '../shared/api.ts'
import {element, winnerText} from './dom.ts'
import {getPreview} from './fetch.ts'
import {showStandings} from './standings.ts'

const postDate = element<HTMLTimeElement>('feed-date')
const winner = element('feed-winner')
const action = element<HTMLButtonElement>('feed-play')
const watch = element<HTMLButtonElement>('feed-watch')
const format = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
let preview: Preview | undefined
let refreshing = false

async function refresh() {
  if (refreshing || document.hidden) return
  refreshing = true
  try {
    preview = await getPreview()
    const final = preview.community.winner
    postDate.dateTime = preview.date
    postDate.textContent = `${format.format(dayStart(preview.date)).toUpperCase()} UTC`
    showStandings(element('feed-standings'), preview.community, 'splash')
    element('feed-stakes').hidden = Boolean(final)
    winner.textContent = final
      ? winnerText(final)
      : `Yesterday · ${winnerText(preview.yesterday)}`
    element('feed-label').textContent = final
      ? preview.todayUrl
        ? 'Go to today’s Split Vote'
        : 'View final split'
      : !preview.signedIn
        ? 'Log in to play'
        : preview.played
          ? 'See your result'
          : 'Pick a side'
    watch.textContent = final ? 'View final split' : 'Watch standings'
    watch.hidden = final ? !preview.todayUrl : preview.signedIn
  } catch {
    if (!preview) {
      winner.textContent = 'Live standings are temporarily unavailable.'
      element('feed-label').textContent = 'Open Split Vote'
    }
  } finally {
    refreshing = false
    action.disabled = false
  }
}

function expand(event: MouseEvent) {
  requestExpandedMode(event, 'game', {title: 'Split Vote'})
}

action.addEventListener('click', event => {
  if (preview?.community.winner && preview.todayUrl)
    navigateTo(preview.todayUrl)
  else if (preview && !preview.community.winner && !preview.signedIn)
    showLoginPrompt()
  else expand(event)
})
watch.addEventListener('click', expand)
window.addEventListener('focus', () => void refresh())
document.addEventListener('visibilitychange', () => void refresh())
window.setInterval(() => void refresh(), 8000)
void refresh()
