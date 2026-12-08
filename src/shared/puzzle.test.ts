import assert from 'node:assert/strict'
import {test} from 'node:test'
import {solve} from '../test/solve.ts'
import {
  FACTIONS,
  generatePuzzle,
  ROUTES,
  replayTurns,
  SIZE,
  scoreVote,
  scoringFaction,
  trace,
  visibleTiles,
} from './puzzle.ts'

test('both gates are solvable on 30 dates under each deterministic rule', () => {
  const dates = Array.from(
    {length: 30},
    (_, day) => `2026-12-${String(day + 1).padStart(2, '0')}`,
  )
  // An earlier center-column decoy finished the wrong route on this seed.
  dates.push('2023-01-29')
  for (const date of dates) {
    for (const winner of FACTIONS) {
      const puzzle = generatePuzzle(date, winner)
      assert.deepEqual(puzzle, generatePuzzle(date, winner))
      assert.equal(puzzle.tiles.length, SIZE ** 2)
      assert.equal(Math.floor(puzzle.source / SIZE), SIZE - 1)
      assert.ok(
        puzzle.gates.sun < puzzle.gates.moon && puzzle.gates.moon < SIZE,
      )
      assert.equal(
        puzzle.tiles.filter(tile => tile.turn === -1).length,
        winner === 'sun' ? 2 : 0,
      )
      const initial = trace(
        puzzle,
        puzzle.tiles.map(tile => tile.rotation),
      )
      assert.equal(initial.faction, null)
      const visible = visibleTiles(puzzle, initial.path)
      if (winner === 'moon') {
        assert.ok(visible)
        assert.ok(visible.has(puzzle.source))
        assert.ok(visible.size < puzzle.tiles.length)
        assert.ok(initial.path.every(index => visible.has(index)))
        assert.ok(
          Object.values(puzzle.gates).every(index => !visible.has(index)),
        )
      } else {
        assert.equal(visible, null)
      }
      const sun = solve(puzzle, 'sun')
      const moon = solve(puzzle, 'moon')
      assert.ok(sun.path.length < moon.path.length)
      assert.ok(
        sun.turns.length > 0 && sun.turns.length <= ROUTES.sun.moveLimit,
      )
      assert.ok(
        moon.turns.length > 0 && moon.turns.length <= ROUTES.moon.moveLimit,
      )
      assert.equal(replayTurns(puzzle, sun.turns).faction, 'sun')
      assert.equal(replayTurns(puzzle, moon.turns).faction, 'moon')
    }
  }
})

test('replay rejects hidden, malformed, and post-terminal turns', () => {
  const puzzle = generatePuzzle('2026-12-08', 'moon')
  const {turns} = solve(puzzle, 'moon')
  for (const input of [
    null,
    {turns},
    [-1],
    [1.5],
    ['22'],
    Array(10).fill(puzzle.source),
  ]) {
    assert.throws(() => replayTurns(puzzle, input), /Invalid turn/)
  }
  assert.throws(() => replayTurns(puzzle, [puzzle.gates.sun]), /darkness/)
  const sun = solve(puzzle, 'sun')
  assert.throws(
    () => replayTurns(puzzle, [...sun.turns, puzzle.source]),
    /Invalid turn/,
  )
})

test('route limits, elapsed-second rounding, minimum score and bonuses match the game', () => {
  assert.equal(scoringFaction('sun', 5), 'sun')
  assert.equal(scoringFaction('sun', 6), null)
  assert.equal(scoringFaction('moon', 9), 'moon')
  assert.equal(scoringFaction('moon', 10), null)
  assert.equal(scoreVote('sun', 5, 1001, false), 963)
  assert.equal(scoreVote('moon', 9, 1001, true), 1409)
  assert.equal(scoreVote('sun', 40, 45_000, false), 100)
  assert.equal(scoreVote('moon', 40, 45_000, true), 180)
})
