export const SIZE = 5
export const NORTH = 0
export const EAST = 1
export const SOUTH = 2
export const WEST = 3
export const FACTIONS = ['sun', 'moon'] as const
export type Faction = (typeof FACTIONS)[number]
export const ROUTES = {
  sun: {moveLimit: 5, multiplier: 1},
  moon: {moveLimit: 9, multiplier: 1.5},
}
export const UNDERDOG_MULTIPLIER = 1.2
export const TIME_LIMIT_MS = 60_000

export type Tile = {shape: 'straight' | 'elbow'; rotation: number; turn: 1 | -1}
export type Puzzle = {
  date: string
  yesterdayWinner: Faction
  /** false on a quiet day (no votes): no twist, so a fresh sub starts fair */
  twist?: boolean
  source: number
  gates: Record<Faction, number>
  tiles: Tile[]
  moveLimit: number
  timeLimitMs: number
}

const STRAIGHT = [NORTH, SOUTH] as const
const ELBOW = [NORTH, EAST] as const
const directions = [NORTH, EAST, SOUTH, WEST]

export function ports(tile: Tile, rotation = tile.rotation): [number, number] {
  const [first, second] = tile.shape === 'straight' ? STRAIGHT : ELBOW
  return [(first + rotation) % 4, (second + rotation) % 4]
}

export function neighbor(index: number, direction: number) {
  const row = Math.floor(index / SIZE)
  const col = index % SIZE
  if (direction === NORTH && row > 0) return index - SIZE
  if (direction === EAST && col < SIZE - 1) return index + 1
  if (direction === SOUTH && row < SIZE - 1) return index + SIZE
  if (direction === WEST && col > 0) return index - 1
  return -1
}

export function trace(puzzle: Puzzle, rotations: readonly number[]) {
  const path: number[] = []
  let index = puzzle.source
  let entry = SOUTH
  while (index !== -1 && !path.includes(index)) {
    const tile = puzzle.tiles[index]
    if (!tile) break
    const [first, second] = ports(tile, rotations[index])
    if (entry !== first && entry !== second) break
    path.push(index)
    const exit = entry === first ? second : first
    if (exit === NORTH && index === puzzle.gates.sun)
      return {path, faction: 'sun' as const}
    if (exit === NORTH && index === puzzle.gates.moon)
      return {path, faction: 'moon' as const}
    index = neighbor(index, exit)
    entry = (exit + 2) % 4
  }
  return {path, faction: null}
}

export function scoringFaction(faction: Faction | null, moves: number) {
  return faction && moves <= ROUTES[faction].moveLimit ? faction : null
}

export function visibleTiles(puzzle: Puzzle, path: readonly number[]) {
  if (puzzle.yesterdayWinner !== 'moon' || puzzle.twist === false) return null
  const visible = new Set<number>()
  for (const index of [puzzle.source, ...path]) {
    visible.add(index)
    for (const direction of directions) {
      const next = neighbor(index, direction)
      if (next !== -1) visible.add(next)
    }
  }
  return visible
}

export function replayTurns(puzzle: Puzzle, input: unknown) {
  if (!Array.isArray(input) || input.length > puzzle.moveLimit)
    throw new Error('Invalid turn sequence.')

  const turns: number[] = []
  const rotations = puzzle.tiles.map(tile => tile.rotation)
  let beam = trace(puzzle, rotations)
  let faction: Faction | null = null
  for (const index of input as unknown[]) {
    if (faction || typeof index !== 'number' || !Number.isInteger(index))
      throw new Error('Invalid turn.')
    const tile = puzzle.tiles[index]
    if (!tile) throw new Error('Invalid turn.')
    const visible = visibleTiles(puzzle, beam.path)
    if (visible && !visible.has(index)) throw new Error('Tile is in darkness.')
    turns.push(index)
    rotations[index] = ((rotations[index] ?? tile.rotation) + tile.turn + 4) % 4
    beam = trace(puzzle, rotations)
    faction = scoringFaction(beam.faction, turns.length)
  }
  return {turns, faction}
}

export function scoreVote(
  faction: Faction,
  moves: number,
  elapsedMs: number,
  underdog: boolean,
) {
  const base = Math.max(
    100,
    1200 - moves * 45 - Math.ceil(elapsedMs / 1000) * 6,
  )
  return Math.round(
    base * ROUTES[faction].multiplier * (underdog ? UNDERDOG_MULTIPLIER : 1),
  )
}

export function seededRandom(seed: string) {
  let state = 2166136261
  for (const char of seed)
    state = Math.imul(state ^ char.charCodeAt(0), 16777619)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function routeOptions(
  first: number,
  gate: number,
  branchRow: number,
  side: number,
) {
  const options: number[][] = []
  function visit(index: number, path: number[]) {
    if (index === gate) {
      options.push(path)
      return
    }
    if (path.length === 8) return
    for (const direction of directions) {
      const next = neighbor(index, direction)
      if (
        next === -1 ||
        path.includes(next) ||
        Math.floor(next / SIZE) > branchRow
      )
        continue
      const col = next % SIZE
      if ((side === WEST && col < 2) || (side === EAST && col > 2)) {
        visit(next, [...path, next])
      }
    }
  }
  visit(first, [first])
  return options
}

function tileFor(entry: number, exit: number): Tile {
  if ((entry + 2) % 4 === exit)
    return {shape: 'straight', rotation: entry % 2, turn: 1}
  const rotation = (entry + 1) % 4 === exit ? entry : exit
  return {shape: 'elbow', rotation, turn: 1}
}

function directionTo(index: number, adjacent: number) {
  const direction = directions.find(step => neighbor(index, step) === adjacent)
  if (direction === undefined) throw new Error('Route tiles must be adjacent.')
  return direction
}

export function generatePuzzle(
  date: string,
  yesterdayWinner: Faction,
  twist = true,
): Puzzle {
  const random = seededRandom(`board/v2/${date}`)
  function pick<T>(items: readonly T[]): T {
    const item = items[Math.floor(random() * items.length)]
    if (item === undefined) throw new Error('No board options available.')
    return item
  }
  const branchRow = pick([2, 3])
  const branch = branchRow * SIZE + 2
  const source = (SIZE - 1) * SIZE + 2
  const gates = {sun: pick([0, 1]), moon: pick([3, 4])}
  const tiles = Array.from(
    {length: SIZE * SIZE},
    (): Tile => ({
      shape: pick(['elbow', 'elbow', 'straight']),
      rotation: pick(directions),
      turn: 1,
    }),
  )

  // An aligned center column keeps unfinished routes from reaching decoys.
  for (let index = source; index >= 0; index -= SIZE) {
    tiles[index] = tileFor(SOUTH, NORTH)
  }
  const switchTile = tileFor(NORTH, pick([WEST, EAST]))
  tiles[branch] = switchTile

  for (const faction of FACTIONS) {
    const side = faction === 'sun' ? WEST : EAST
    const options = routeOptions(
      neighbor(branch, side),
      gates[faction],
      branchRow,
      side,
    )
    const lengths = options.map(route => route.length)
    const length =
      faction === 'sun' ? Math.min(...lengths) : Math.max(...lengths)
    const route = pick(options.filter(option => option.length === length))
    const special = pick(route.slice(1, -1))
    const solved = route.map((index, step) => {
      const previous = route[step - 1] ?? branch
      const next = route[step + 1]
      const entry = directionTo(index, previous)
      const exit = next === undefined ? NORTH : directionTo(index, next)
      const tile = tileFor(entry, exit)
      if (index === special && twist && yesterdayWinner === 'sun')
        tile.turn = -1
      return {index, tile, scramble: 0}
    })

    // Leave zero or one spare turn on each route, including the shared switch.
    const switchCost =
      (tileFor(SOUTH, side).rotation - switchTile.rotation + 4) % 4
    let turnsLeft = ROUTES[faction].moveLimit - switchCost - pick([0, 1])
    const candidates = [...solved]
    while (turnsLeft > 0) {
      const step = pick(candidates)
      const maxTurns = step.tile.shape === 'straight' ? 1 : 3
      step.scramble += 1
      if (step.scramble === maxTurns)
        candidates.splice(candidates.indexOf(step), 1)
      turnsLeft -= 1
    }
    for (const {index, tile, scramble} of solved) {
      tile.rotation = (tile.rotation - scramble * tile.turn + 4) % 4
      tiles[index] = tile
    }
  }

  return {
    date,
    yesterdayWinner,
    twist,
    source,
    gates,
    tiles,
    moveLimit: ROUTES.moon.moveLimit,
    timeLimitMs: TIME_LIMIT_MS,
  }
}
