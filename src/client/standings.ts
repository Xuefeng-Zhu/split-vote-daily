import {type Community, factionName, leader, number} from '../shared/api.ts'
import {type Faction, UNDERDOG_MULTIPLIER} from '../shared/puzzle.ts'
import {select} from './dom.ts'

export const multiplier = (value: number) => `×${value.toFixed(1)}`

export function showStandings(
  view: HTMLElement,
  {totals, winner}: Community,
  mode: string,
  ownFaction?: Faction | null,
) {
  const {sunScore, moonScore, sunPlayers, moonPlayers} = totals
  const players = sunPlayers + moonPlayers
  const leading = leader(totals)
  const trailing = leading === 'sun' ? 'moon' : 'sun'
  const margin = number.format(Math.abs(sunScore - moonScore))
  const count = select(view, '[data-player-count]')
  const fill = select(view, '[data-tug-fill]')
  count.textContent = `${number.format(players)} ${players === 1 ? 'player' : 'players'}`
  fill.style.width = `${players ? (100 * sunScore) / (sunScore + moonScore) : 50}%`
  select(view, '[data-sun]').textContent = number.format(sunScore)
  select(view, '[data-moon]').textContent = number.format(moonScore)
  select(view, '[data-split-label]').textContent = winner
    ? 'Final split'
    : 'Live split'
  view.toggleAttribute('data-final', Boolean(winner))
  view.toggleAttribute('data-empty', !players)

  const note = select(view, '[data-standing-note]')
  const bonus = select(view, '[data-underdog]')
  note.textContent = ''
  if (!winner && players <= 2 && (mode === 'start' || mode === 'splash')) {
    note.textContent = 'Be one of the first to pick a side.'
  } else if (!winner && leading) {
    note.textContent = ownFaction
      ? `Your faction ${ownFaction === leading ? 'leads' : 'trails'} by ${margin} pts.`
      : `${factionName[trailing]} trails by ${margin}${mode === 'start' ? ' — you could flip it.' : ' pts.'}`
  } else if (!winner && players) {
    note.textContent = 'Sun and Moon are tied.'
  } else if (!winner) {
    note.textContent = 'Be one of the first to pick a side.'
  } else if (players && leading) {
    note.textContent = `${factionName[leading]} finished ${margin} pts ahead.`
  }
  bonus.hidden = Boolean(winner) || !leading || mode === 'result'
  bonus.textContent = `${multiplier(UNDERDOG_MULTIPLIER)} underdog`
  bonus.dataset.faction = trailing
  select(view, '.standing-note').hidden = !note.textContent && bonus.hidden
}

export function showRecent(view: HTMLElement, recent: Community['recent']) {
  view.hidden = !recent.length
  const items = recent.map(({username, faction, score}) => {
    const row = document.createElement('li')
    const points = document.createElement('span')
    points.className = `${faction}-text mono`
    points.textContent = `${factionName[faction]} · ${number.format(score)}`
    row.append(`u/${username}`, points)
    return row
  })
  select(view, 'ul').replaceChildren(...items)
}
