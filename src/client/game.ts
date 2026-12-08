import {canRunAsUser, navigateTo, showLoginPrompt} from '@devvit/web/client'
import {
  type Attempt,
  type Community,
  dayStart,
  factionName,
  number,
  type Result,
  shareText,
  type Today,
} from '../shared/api.ts'
import {
  FACTIONS,
  type Faction,
  neighbor,
  ports,
  ROUTES,
  replayTurns,
  SIZE,
  scoringFaction,
  type Tile,
  trace,
  UNDERDOG_MULTIPLIER,
  visibleTiles,
} from '../shared/puzzle.ts'
import {element, select, winnerText} from './dom.ts'
import {
  getCommunity,
  getToday,
  joinSubreddit,
  postResultComment,
  startAttempt,
  submitResult,
} from './fetch.ts'
import {activateSound, bindSound, playSound} from './sound.ts'
import {multiplier, showRecent, showStandings} from './standings.ts'

const screens = ['start', 'play', 'result', 'archive'] as const
const directionNames = ['north', 'east', 'south', 'west']
const dateFormat = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
const board = element('board')
const circuit = element('circuit')
const gates = {
  sun: select(document, '.gate-sun'),
  moon: select(document, '.gate-moon'),
}
const startButton = element<HTMLButtonElement>('start-button')
const shareButton = element<HTMLButtonElement>('share-button')
const retryButton = element<HTMLButtonElement>('retry-button')
const template = element<HTMLTemplateElement>('standings-template')
const standings = document.querySelectorAll<HTMLElement>('[data-standings]')
for (const view of standings) view.append(template.content.cloneNode(true))

let today: Today | undefined
let screen: (typeof screens)[number] = 'start'
let attemptKey: string | undefined
let deadline = 0
let clockInterval = 0
let lastSeconds = 60
let turns: number[] = []
let angles: number[] = []
let buttons: HTMLButtonElement[] = []
let pending = false
let saving = false
let rovingIndex = 0
let refreshing = false
let retry: (() => void) | null = null

function drawMasthead() {
  // Vector strokes keep the Chinese title legible in webviews with no CJK font.
  const context = element<HTMLCanvasElement>('masthead-glyphs').getContext('2d')
  if (!context) return
  context.scale(2, 2)
  context.strokeStyle = '#fff6e8'
  context.lineWidth = 1.4
  context.lineCap = 'round'
  context.lineJoin = 'round'
  const strokes = [
    'M7 2 Q5 6 2 8 M11 2 Q14 6 17 8 M5 9 H14 L13.6 15 Q13.4 17 11 17 M9 9 Q8.3 14 4 17',
    'M24 3 V15 M24 8 H27 M21 8 V16 M20 16 L27 14.8 M28 5 H37 M33 2 V9 M28 9 H36 Q34 14 27 17 M29 10 Q31 15 37 17',
    'M47 2 V7 M47 4 H55 M43 7 H54 V12 H43 Z M43 14 L41.8 17 M47 14.5 L47.4 17 M50.6 14.5 L51.5 17 M54.5 14 L56.4 17',
  ]
  for (const stroke of strokes) context.stroke(new Path2D(stroke))
}

function show(next: typeof screen) {
  screen = next
  for (const name of screens) element(name).hidden = name !== screen
  element('masthead-glyphs').hidden = screen !== 'start'
  element('masthead-name').hidden = screen === 'start'
  if (screen !== 'start')
    element(`${screen}-title`).focus({preventScroll: true})
}

function showMessage(message = '', action: (() => void) | null = null) {
  element('message-text').textContent = message
  element('game-message').hidden = !message
  retryButton.hidden = !action
  retry = action
}

function updateTwist({yesterday, puzzle}: Today) {
  const {faction} = yesterday
  if (puzzle.twist === false) {
    const calm = document.createElement('strong')
    calm.textContent = 'Fresh circuit.'
    element('start-twist').dataset.theme = ''
    element('play-twist').dataset.theme = ''
    element('start-twist').replaceChildren(
      calm,
      " No twist today. Your votes decide tomorrow's.",
    )
    element('play-twist').textContent = 'No twist today. All tiles turn right.'
    return
  }
  const name = document.createElement('strong')
  name.textContent = `${winnerText(yesterday)} yesterday.`
  const rule =
    faction === 'sun'
      ? ' Today two mirror tiles turn left.'
      : ' Today only tiles near the light are visible.'
  element('start-twist').dataset.theme = faction
  element('play-twist').dataset.theme = faction
  element('start-twist').replaceChildren(name, rule)
  element('play-twist').textContent =
    faction === 'sun'
      ? 'Mirror tiles ↶ turn left. Other tiles turn right.'
      : 'Follow the light. Only visible tiles can turn.'
}

function updateRoutes(faction: Faction | null) {
  element('moves').textContent = String(turns.length)
  for (const side of FACTIONS) {
    const route = ROUTES[side]
    const left = Math.max(0, route.moveLimit - turns.length)
    const closed =
      (left === 0 && faction !== side) || Boolean(faction && faction !== side)
    const label = select(document, `[data-play-route="${side}"]`)
    label.textContent = closed
      ? 'closed'
      : `${left} left · ${multiplier(route.multiplier)}`
    label.parentElement?.classList.toggle('closed', closed)
    gates[side].classList.toggle('closed', closed)
  }
}

function renderCommunity(community: Community) {
  if (!today) return
  const votes = (split: Community) =>
    split.totals.sunPlayers + split.totals.moonPlayers
  if (
    votes(community) < votes(today.community) ||
    (today.community.winner && !community.winner)
  )
    return
  today.community = community
  for (const view of standings) {
    const mode = view.dataset.standings ?? ''
    showStandings(
      view,
      community,
      mode,
      mode === 'result' ? today.result?.faction : undefined,
    )
  }
  for (const view of document.querySelectorAll<HTMLElement>('[data-recent]'))
    showRecent(view, community.recent)
}

async function refreshCommunity() {
  if (
    !today ||
    refreshing ||
    document.hidden ||
    (today.community.winner && today.todayUrl)
  )
    return
  refreshing = true
  try {
    const community = await getCommunity()
    if (community.winner && (!today.community.winner || !today.todayUrl)) {
      const previousScreen = screen
      today = await getToday()
      if (!today.community.winner) return
      if (previousScreen === 'archive') {
        element('today-button').hidden = !today.todayUrl
        renderCommunity(today.community)
      } else if (previousScreen !== 'result' || !today.result) {
        showArchive()
      } else {
        element('result-back').hidden = !today.community.winner
        renderCommunity(today.community)
      }
    } else {
      renderCommunity(community)
    }
  } catch {
    // The next poll or focus change retries.
  } finally {
    refreshing = false
  }
}

function remainingTime() {
  return Math.max(0, deadline - performance.now())
}

function updateClock() {
  const seconds = Math.ceil(remainingTime() / 1000)
  const clock = element('clock')
  clock.textContent = `0:${String(seconds).padStart(2, '0')}`
  clock.classList.toggle('urgent', seconds <= 10)
  if (seconds > 0 && seconds <= 5 && seconds < lastSeconds && !pending)
    playSound('tick')
  lastSeconds = seconds
  if (seconds === 0 && !pending) finish(null)
}

function makeTile(tile: Tile, index: number) {
  const button = document.createElement('button')
  button.className = 'tile'
  button.type = 'button'
  button.dataset.tile = String(index)
  button.dataset.turn = String(tile.turn)
  button.tabIndex = index === rovingIndex ? 0 : -1
  const piece = document.createElement('span')
  piece.className = 'piece'
  piece.setAttribute('aria-hidden', 'true')
  const north = document.createElement('i')
  const other = document.createElement('i')
  other.className = tile.shape === 'elbow' ? 'arm-east' : 'arm-south'
  piece.append(north, other)
  button.append(piece)
  if (tile.turn !== 1) {
    const mark = document.createElement('span')
    mark.className = 'tile-mark'
    mark.setAttribute('aria-hidden', 'true')
    mark.textContent = '↶'
    button.append(mark)
  }
  return button
}

function setTabStop(index: number) {
  const previous = buttons[rovingIndex]
  const next = buttons[index]
  if (index === rovingIndex || !previous || !next) return
  previous.tabIndex = -1
  next.tabIndex = 0
  rovingIndex = index
}

function paintBoard() {
  if (!today) return null
  const {puzzle} = today
  const rotations = angles.map(angle => ((angle % 4) + 4) % 4)
  const beam = trace(puzzle, rotations)
  const live = new Set(beam.path)
  const visible = visibleTiles(puzzle, beam.path)
  for (const [index, button] of buttons.entries()) {
    const tile = puzzle.tiles[index]
    const angle = angles[index]
    if (!tile || angle === undefined) continue
    const dark = visible !== null && !visible.has(index)
    button.style.setProperty('--angle', `${angle * 90}deg`)
    button.classList.toggle('powered', live.has(index))
    button.classList.toggle('dark', dark)
    button.setAttribute('aria-disabled', String(dark || Boolean(pending)))
    const location = `Row ${Math.floor(index / SIZE) + 1}, column ${(index % SIZE) + 1}`
    const orientation = ports(tile, rotations[index])
      .map(port => directionNames[port])
      .join(' and ')
    const state = tile.turn === -1 ? ', mirror tile, turns left' : ''
    button.setAttribute(
      'aria-label',
      dark
        ? `${location}, in darkness`
        : `${location}, ${orientation}${state}${live.has(index) ? ', powered' : ''}`,
    )
  }
  return beam.faction
}

function saveTurns() {
  if (!attemptKey) return
  try {
    sessionStorage.setItem(attemptKey, JSON.stringify(turns))
  } catch {
    // The server timer and one-attempt limit still apply.
  }
}

function resume({startedAt, serverNow}: Attempt) {
  if (!today) return
  const {puzzle} = today
  clearInterval(clockInterval)
  pending = false
  deadline =
    performance.now() +
    Math.max(0, puzzle.timeLimitMs - (serverNow - startedAt))
  attemptKey = `sv:turns:${puzzle.date}:${startedAt}`
  turns = []
  try {
    const saved: unknown = JSON.parse(
      sessionStorage.getItem(attemptKey) ?? '[]',
    )
    turns = replayTurns(puzzle, saved).turns
  } catch {
    // Begin with the original tile positions if local turns are unavailable.
  }
  angles = puzzle.tiles.map(tile => tile.rotation)
  for (const index of turns) {
    const tile = puzzle.tiles[index]
    if (tile) angles[index] = (angles[index] ?? tile.rotation) + tile.turn
  }
  rovingIndex = turns.at(-1) ?? puzzle.source
  buttons = puzzle.tiles.map(makeTile)
  board.replaceChildren(...buttons)
  for (const faction of FACTIONS)
    gates[faction].style.gridColumn = String((puzzle.gates[faction] % SIZE) + 1)
  const faction = scoringFaction(paintBoard(), turns.length)
  updateRoutes(faction)
  show('play')
  lastSeconds = 60
  clockInterval = window.setInterval(updateClock, 160)
  updateClock()
  if ((faction || turns.length === puzzle.moveLimit) && !pending)
    finish(faction)
}

function rotate(index: number) {
  if (!today || pending || buttons[index]?.classList.contains('dark')) return
  if (!remainingTime()) {
    finish(null)
    return
  }
  const tile = today.puzzle.tiles[index]
  if (!tile) return
  activateSound()
  const powered = board.querySelectorAll('.powered').length
  setTabStop(index)
  angles[index] = (angles[index] ?? tile.rotation) + tile.turn
  turns.push(index)
  saveTurns()
  const faction = scoringFaction(paintBoard(), turns.length)
  updateRoutes(faction)
  if (faction || turns.length >= today.puzzle.moveLimit) finish(faction)
  else
    playSound(
      board.querySelectorAll('.powered').length > powered ? 'beam' : 'turn',
    )
}

function finish(faction: Faction | null) {
  if (pending) return
  pending = true
  paintBoard()
  if (faction) {
    circuit.dataset.win = faction
    gates[faction].classList.add('active')
    playSound(faction)
  }
  void saveResult()
}

async function saveResult() {
  if (!today || !pending || saving) return
  saving = true
  showMessage()
  try {
    const saved = await submitResult(turns)
    clearInterval(clockInterval)
    if (
      saved.result.faction &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      await new Promise<void>(resolve => setTimeout(resolve, 470))
    }
    if (saved.result.overtook) playSound('flip')
    else if (!saved.result.faction) playSound('end')
    if (attemptKey) {
      try {
        sessionStorage.removeItem(attemptKey)
      } catch {
        // The server has already saved the result.
      }
    }
    today.result = saved.result
    renderCommunity(saved.community)
    showResult(saved.result, true)
    void refreshCommunity()
  } catch (error) {
    showMessage(
      error instanceof Error ? error.message : 'Couldn’t save the result.',
      () => void saveResult(),
    )
    void refreshCommunity()
  } finally {
    saving = false
  }
}

function showResult(saved: Result, animate = false) {
  const {faction, overtook} = saved
  const card = element('result-card')
  card.dataset.faction = faction ?? ''
  card.classList.toggle('lead-flipped', Boolean(overtook))
  card.classList.toggle('celebrate', Boolean(animate && overtook))
  const celebration = element('celebration')
  celebration.hidden = !overtook
  if (overtook) {
    celebration.replaceChildren(
      ...Array.from({length: 24}, (_, index) => {
        const spark = document.createElement('i')
        spark.style.setProperty('--bearing', `${index * 15}deg`)
        spark.style.setProperty('--distance', `${100 + (index % 4) * 20}px`)
        spark.style.setProperty('--delay', `${(index % 5) * 42}ms`)
        return spark
      }),
    )
  }
  const symbol = element('result-symbol')
  symbol.className = faction ? `${faction}-symbol` : ''
  symbol.textContent = faction ? '' : '×'
  element('result-kicker').textContent = faction
    ? `${overtook ? 'Lead flipped · ' : ''}${factionName[faction]} ${overtook ? 'gate' : 'faction'}`
    : 'Circuit unlit'
  element('result-title').textContent = overtook
    ? `You overtook the ${factionName[overtook]}!`
    : faction
      ? `You lit the ${factionName[faction]} gate.`
      : saved.reason === 'time'
        ? 'Time ran out.'
        : 'Out of moves.'
  element('score').textContent = number.format(saved.score)
  element('result-details').textContent =
    `${saved.moves} ${saved.moves === 1 ? 'move' : 'moves'} · ${Math.ceil(saved.elapsedMs / 1000)}s`
  const bonuses = element('result-bonuses')
  const labels: string[] = []
  if (faction === 'moon')
    labels.push(`${multiplier(ROUTES.moon.multiplier)} Moon route`)
  if (saved.underdog) labels.push(`${multiplier(UNDERDOG_MULTIPLIER)} underdog`)
  bonuses.textContent = labels.join(' · ')
  bonuses.hidden = !labels.length
  element('result-streak').textContent = `${saved.streak}-day streak`
  element('result-back').hidden = !today?.community.winner
  const join = element<HTMLButtonElement>('join')
  join.hidden = !today?.subredditName
  if (!join.disabled)
    join.textContent = `Join r/${today?.subredditName} for tomorrow’s puzzle`
  if (today?.shared) showPosted()
  show('result')
}

function showArchive() {
  const winner = today?.community.winner
  if (!today || !winner) return
  clearInterval(clockInterval)
  showMessage()
  element('archive-card').dataset.faction = winner.faction
  element('archive-symbol').className = `${winner.faction}-symbol`
  element('archive-title').textContent = `${factionName[winner.faction]} won.`
  element('archive-note').textContent =
    winner.reason === 'score'
      ? winner.faction === 'sun'
        ? 'Two mirror tiles turn left on the next board.'
        : 'Darkness falls on the next board.'
      : winnerText(winner)
  element('today-button').hidden = !today.todayUrl
  element('archive-result').hidden = !today.result
  renderCommunity(today.community)
  show('archive')
}

function showPosted() {
  shareButton.disabled = true
  element('share-status').textContent = 'Posted to comments.'
  element('share-fallback').hidden = true
}

async function share(event: MouseEvent) {
  if (!today?.result || shareButton.disabled) return
  shareButton.disabled = true
  const status = element('share-status')
  status.textContent = 'Posting your result…'
  try {
    if (
      (await canRunAsUser(event)) &&
      (await postResultComment()).status === 'posted'
    ) {
      today.shared = true
      showPosted()
      return
    }
  } catch {
    // The result can still be copied when posting is unavailable.
  }
  const text = shareText(today.result)
  const input = element<HTMLTextAreaElement>('share-fallback')
  let copied = false
  try {
    await navigator.clipboard.writeText(text)
    copied = true
  } catch {
    input.value = text
    input.hidden = false
    input.focus({preventScroll: true})
    input.select()
    try {
      copied = document.execCommand('copy')
    } catch {
      // Leave the result selected for manual copying.
    }
  }
  input.hidden = copied
  shareButton.disabled = false
  if (copied) shareButton.focus({preventScroll: true})
  status.textContent = copied
    ? 'Copied! Paste it into the comments.'
    : 'Copy the selected text into the comments.'
}

async function join(event: MouseEvent) {
  const button = element<HTMLButtonElement>('join')
  button.disabled = true
  try {
    if ((await canRunAsUser(event)) && (await joinSubreddit()).joined) {
      button.textContent = `Joined r/${today?.subredditName}`
      return
    }
  } catch {
    // The player can retry from their result.
  }
  button.disabled = false
  button.textContent = 'Couldn’t join. Try again.'
}

async function start() {
  if (!today) return
  if (!today.signedIn) {
    showLoginPrompt()
    return
  }
  activateSound()
  startButton.disabled = true
  showMessage()
  try {
    const response = await startAttempt()
    if ('result' in response) {
      today.result = response.result
      showResult(response.result)
      void refreshCommunity()
    } else {
      resume(response.attempt)
      void refreshCommunity()
    }
  } catch (error) {
    showMessage(
      error instanceof Error ? error.message : 'Couldn’t start the circuit.',
    )
    startButton.disabled = false
    void refreshCommunity()
  }
}

async function load() {
  showMessage()
  try {
    today = await getToday()
    const day = element<HTMLTimeElement>('day')
    day.dateTime = today.date
    day.textContent = `${dateFormat.format(dayStart(today.date)).toUpperCase()} UTC`
    updateTwist(today)
    for (const faction of FACTIONS) {
      const route = ROUTES[faction]
      select(document, `[data-route="${faction}"]`).textContent =
        `${route.moveLimit} moves max · ${multiplier(route.multiplier)}`
    }
    element('start-streak').textContent = `${today.streak}-day streak`
    element('start-streak').hidden = !today.signedIn
    renderCommunity(today.community)
    if (today.community.winner) showArchive()
    else if (today.result) showResult(today.result)
    else if (today.attempt) resume(today.attempt)
    else {
      element('start-label').textContent = today.signedIn
        ? 'Play today'
        : 'Log in to play'
      startButton.disabled = false
    }
  } catch (error) {
    showMessage(
      error instanceof Error ? error.message : 'Couldn’t load Split Vote.',
      () => void load(),
    )
  }
}

bindSound(element('sound'))
startButton.addEventListener('click', () => void start())
shareButton.addEventListener('click', event => void share(event))
retryButton.addEventListener('click', () => retry?.())
element('join').addEventListener('click', event => void join(event))
element('result-back').addEventListener('click', showArchive)
element('archive-result').addEventListener('click', () => {
  if (today?.result) showResult(today.result)
})
element('today-button').addEventListener('click', () => {
  if (today?.todayUrl) navigateTo(today.todayUrl)
})

board.addEventListener('click', event => {
  if (!(event.target instanceof Element)) return
  const button = event.target.closest<HTMLButtonElement>('[data-tile]')
  if (button) rotate(Number(button.dataset.tile))
})
board.addEventListener('focusin', event => {
  if (
    event.target instanceof HTMLButtonElement &&
    event.target.dataset.tile !== undefined
  )
    setTabStop(Number(event.target.dataset.tile))
})
board.addEventListener('keydown', event => {
  const direction = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].indexOf(
    event.key,
  )
  if (direction < 0) return
  event.preventDefault()
  const next = neighbor(rovingIndex, direction)
  if (next >= 0) buttons[next]?.focus()
})

window.addEventListener('focus', () => void refreshCommunity())
window.setInterval(() => void refreshCommunity(), 6000)
drawMasthead()
void load()
