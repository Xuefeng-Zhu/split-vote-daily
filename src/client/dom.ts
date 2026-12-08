import {factionName, type Winner} from '../shared/api.ts'

export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (!node) throw new Error(`Missing Split Vote element: ${id}`)
  return node as T
}

export function select<T extends HTMLElement>(
  root: ParentNode,
  selector: string,
): T {
  const node = root.querySelector<T>(selector)
  if (!node) throw new Error(`Missing Split Vote element: ${selector}`)
  return node
}

export function winnerText(winner: Winner) {
  const name = factionName[winner.faction]
  if (winner.reason === 'quiet') return `Quiet day · ${name} won the coin flip`
  if (winner.reason === 'tie') return `Tie · ${name} won the coin flip`
  return `${name} won`
}
