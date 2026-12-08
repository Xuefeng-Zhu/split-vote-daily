import assert from 'node:assert/strict'
import {
  type Faction,
  NORTH,
  neighbor,
  type Puzzle,
  ports,
  ROUTES,
  SOUTH,
  scoringFaction,
  trace,
  visibleTiles,
} from '../shared/puzzle.ts'

function terminalAfter(puzzle: Puzzle, turns: number[]) {
  const rotations = puzzle.tiles.map(tile => tile.rotation)
  let beam = trace(puzzle, rotations)
  for (const [step, index] of turns.entries()) {
    const visible = visibleTiles(puzzle, beam.path)
    if (visible && !visible.has(index)) return null
    const tile = puzzle.tiles[index]
    assert.ok(tile)
    rotations[index] = ((rotations[index] ?? tile.rotation) + tile.turn + 4) % 4
    beam = trace(puzzle, rotations)
    const faction = scoringFaction(beam.faction, step + 1)
    if (faction)
      return {faction, path: beam.path, turns: turns.slice(0, step + 1)}
  }
  return null
}

// Search routes by their actual turn cost, then play them from the source outward.
export function solve(puzzle: Puzzle, faction: Faction) {
  type Step = {index: number; count: number}
  let shortest: NonNullable<ReturnType<typeof terminalAfter>> | null = null
  function visit(
    index: number,
    entry: number,
    seen: Set<number>,
    cost: number,
    path: Step[],
  ) {
    if (shortest && path.length >= shortest.path.length) return
    const tile = puzzle.tiles[index]
    assert.ok(tile)
    const orientations = tile.shape === 'straight' ? 2 : 4
    for (let count = 0; count < orientations; count++) {
      const total = cost + count
      if (total > ROUTES[faction].moveLimit) break
      const rotation = (tile.rotation + count * tile.turn + 4) % 4
      const [first, second] = ports(tile, rotation)
      if (first !== entry && second !== entry) continue
      const exit = first === entry ? second : first
      const nextPath = [...path, {index, count}]
      if (exit === NORTH && index === puzzle.gates[faction]) {
        const actions = nextPath.flatMap(turn =>
          Array.from({length: turn.count}, () => turn.index),
        )
        const actual = terminalAfter(puzzle, actions)
        if (
          actual?.faction === faction &&
          (!shortest || actual.path.length < shortest.path.length)
        )
          shortest = actual
      }
      const next = neighbor(index, exit)
      if (next === -1 || seen.has(next)) continue
      visit(next, (exit + 2) % 4, new Set([...seen, next]), total, nextPath)
    }
  }
  visit(puzzle.source, SOUTH, new Set([puzzle.source]), 0, [])
  assert.ok(
    shortest,
    `${puzzle.date} (${puzzle.yesterdayWinner}) cannot reach ${faction}`,
  )
  return shortest as NonNullable<ReturnType<typeof terminalAfter>>
}
