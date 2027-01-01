import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'
import { add, cross, distance, dot, length, rotate, times, type Vec3 } from './vec.ts'

/** Width of a grid cell. Millimetres, as are all lengths here. */
const CELL = 3
/** Larger cells are used when a model would need more than this many. */
const MOST_CELLS = 2_000_000
/** Room to go around the outside of the model. */
const MARGIN = 30
/** From the middle of a cord to anything solid. The cord is 6.8 wide and 2.4 thick. */
const FROM_PARTS = 4.5
/** From the middle of one cord to the middle of another. */
const FROM_CORDS = 7
/** A cord this close to a surface goes through it. The routes that go around keep twice as far away. */
const THROUGH = 2
/** Cells this near a surface count as inside the part. It is more than the above, because a cord can be anywhere in its cell. */
const INSIDE = 3
/** Between the points that stand for a part's surface. */
const SAMPLE = 2
/** Between the points of a cord. */
const LINK = 5
/** The smallest radius to bend a cord with, if there is room. */
export const TIGHTEST = 10
/** How strongly a cord pushes back against bending, from 0 to 1. */
const STIFF = 0.3
/** How long to let a cord settle, and how often to try again with a longer one. */
const ROUNDS = 60
const MOST_TRIES = 10
/** The same for a cord that is held somewhere. There, a longer one only gets wavy. */
const MOST_HELD_TRIES = 1
/** How much more the distance still to go counts between stops. The way may be a little longer, but it is found fast enough to follow the pointer. */
const HURRY = 2

/** What a cell holds, from best to worst, and how much longer a way through it seems. Nothing is closed off, so there is always a way. */
const [FREE, CORD, CLOSE, SOLID] = [0, 1, 2, 3]
const COST = [1, 5, 80, 400]

/** A place a cord has to pass. In a narrow opening it goes straight through, one way or the other. */
export interface Stop {
  at: Vec3
  along?: Vec3
}

/** Finds ways for cords through the space that parts leave free. */
export interface Router {
  /** Whether every point is clear of parts and of cords already laid. */
  isClear(points: Vec3[]): boolean
  /** A smooth way that leaves `a` and arrives at `b` along the directions given, past the stops in order. */
  find(a: Vec3, outA: Vec3, b: Vec3, outB: Vec3, stops?: Stop[]): Vec3[]
  /** Makes later cords keep clear of this one. */
  lay(points: Vec3[]): void
  /** Forgets the cords already laid. */
  clear(): void
}

/** The radius of a cord's tightest bend. */
export function tightest(points: Vec3[]): number {
  let least = Infinity
  for (let i = 1; i < points.length - 1; i++) {
    const [before, after] = [add(points[i], points[i - 1], -1), add(points[i + 1], points[i], -1)]
    const turned = 2 * length(cross(before, after))
    // Straight on has no radius. Straight back is as tight as can be.
    if (turned > 1e-6) least = Math.min(least, (length(before) * length(after) * distance(points[i - 1], points[i + 1])) / turned)
    else if (dot(before, after) < 0) return 0
  }
  return least
}

const surfaces = new WeakMap<Part, Vec3[]>()

/** Points spread over a part's surface, in its own coordinates. */
export function surfaceOf(shape: Part): Vec3[] {
  const known = surfaces.get(shape)
  if (known) return known
  const { positions, indices } = shape
  const points = new Map<string, Vec3>()
  const corner = (i: number) => positions.slice(indices[i] * 3, indices[i] * 3 + 3) as Vec3
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [corner(t), corner(t + 1), corner(t + 2)]
    const count = Math.max(1, Math.ceil(Math.max(distance(a, b), distance(b, c), distance(c, a)) / SAMPLE))
    const [u, v] = [times(add(b, a, -1), 1 / count), times(add(c, a, -1), 1 / count)]
    for (let i = 0; i <= count; i++)
      for (let k = 0; k <= count - i; k++) {
        const point = add(add(a, u, i), v, k)
        const key = point.map((n) => Math.round(n / SAMPLE)).join()
        if (!points.has(key)) points.set(key, point)
      }
  }
  const found = [...points.values()]
  surfaces.set(shape, found)
  return found
}

/** Whether each cord goes through a part somewhere. */
export function goThrough(cords: Vec3[][], parts: PlacedPart[], library: Map<string, Part>): boolean[] {
  const cellOf = (p: Vec3) => p.map((n) => Math.round(n / THROUGH))
  /** Points of the cords, a millimetre or so apart, listed in every cell that touches theirs. */
  const cells = new Map<string, { cord: number; at: Vec3 }[]>()
  cords.forEach((points, cord) =>
    points.slice(1).forEach((to, i) => {
      const count = Math.ceil(distance(points[i], to))
      for (let k = 0; k < count; k++) {
        const at = add(times(points[i], 1 - k / count), to, k / count)
        const [x, y, z] = cellOf(at)
        for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const dz of [-1, 0, 1]) {
          const key = [x + dx, y + dy, z + dz].join()
          const near = cells.get(key)
          if (near) near.push({ cord, at })
          else cells.set(key, [{ cord, at }])
        }
      }
    }),
  )
  const found = cords.map(() => false)
  for (const p of parts) {
    const shape = library.get(p.part)
    for (const own of shape ? surfaceOf(shape) : []) {
      const point = add(p.position, rotate(p.rotation, own))
      for (const { cord, at } of cells.get(cellOf(point).join()) ?? []) if (distance(point, at) < THROUGH) found[cord] = true
    }
  }
  return found
}

export function createRouter(parts: PlacedPart[], library: Map<string, Part>): Router {
  const solid = parts.flatMap((p) => {
    const shape = library.get(p.part)
    return shape ? surfaceOf(shape).map((point) => add(p.position, rotate(p.rotation, point))) : []
  })
  const low: Vec3 = [Infinity, Infinity, Infinity]
  const high: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const point of solid)
    for (let k = 0; k < 3; k++) {
      low[k] = Math.min(low[k], point[k])
      high[k] = Math.max(high[k], point[k])
    }
  const floor = low[1] + FROM_PARTS / 2 // the robot stands on it, so nothing hangs lower
  const from: Vec3 = [low[0] - MARGIN, floor, low[2] - MARGIN]
  const room = add(add(high, [MARGIN, MARGIN, MARGIN]), from, -1)
  const cell = Math.max(CELL, Math.cbrt((room[0] * room[1] * room[2]) / MOST_CELLS))
  const [nx, ny, nz] = room.map((n) => Math.ceil(n / cell) + 1)
  const grid = new Uint8Array(nx * ny * nz)

  const cellOf = (p: Vec3) => {
    const [x, y, z] = [0, 1, 2].map((k) => Math.round((p[k] - from[k]) / cell))
    return x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz ? -1 : x + nx * (y + ny * z)
  }
  const middleOf = (i: number): Vec3 => [from[0] + (i % nx) * cell, from[1] + (Math.floor(i / nx) % ny) * cell, from[2] + Math.floor(i / (nx * ny)) * cell]
  /** Outside the grid there is only the floor to hit. */
  const holds = (p: Vec3) => {
    const at = cellOf(p)
    return p[1] < floor - cell ? SOLID : at < 0 ? FREE : grid[at]
  }

  /** Marks the cells within `radius` of a point. */
  function mark(point: Vec3, radius: number, as: number) {
    const [first, last] = [-1, 1].map((sign) => point.map((n, k) => (n - from[k] + sign * radius) / cell))
    const [x0, y0, z0] = first.map((n) => Math.max(0, Math.ceil(n)))
    const [x1, y1, z1] = last.map((n, k) => Math.min([nx, ny, nz][k] - 1, Math.floor(n)))
    for (let z = z0; z <= z1; z++)
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const off = (from[0] + x * cell - point[0]) ** 2 + (from[1] + y * cell - point[1]) ** 2 + (from[2] + z * cell - point[2]) ** 2
          const at = x + nx * (y + ny * z)
          if (off <= radius * radius && grid[at] < as) grid[at] = as
        }
  }
  for (const point of solid) {
    mark(point, FROM_PARTS, CLOSE)
    mark(point, INSIDE, SOLID)
  }

  const between = (a: Vec3, b: Vec3, step: number) => {
    const count = Math.max(1, Math.ceil(distance(a, b) / step))
    return Array.from({ length: count + 1 }, (_, i) => add(times(a, 1 - i / count), b, i / count))
  }
  const worst = (points: Vec3[]) => points.reduce((most, p) => Math.max(most, holds(p)), FREE)

  /** The space around the model and everything open to it, but not the hollows in and between parts. Worked out when first needed. */
  let outside: Uint8Array | null = null
  function findOutside(): Uint8Array {
    if (outside) return outside
    outside = new Uint8Array(grid.length)
    const open = [0] // a corner of the grid, in the margin
    outside[0] = 1
    for (let at = open.pop(); at !== undefined; at = open.pop()) {
      const [x, y] = [at % nx, Math.floor(at / nx) % ny]
      const next = [x > 0 ? at - 1 : -1, x < nx - 1 ? at + 1 : -1, y > 0 ? at - nx : -1, y < ny - 1 ? at + nx : -1, at - nx * ny, at + nx * ny]
      for (const cell of next) {
        if (cell < 0 || cell >= grid.length || outside[cell] || grid[cell] >= CLOSE) continue
        outside[cell] = 1
        open.push(cell)
      }
    }
    return outside
  }

  /** The cheapest way from cell to cell (A*). Without a goal, to the nearest cell in the open. */
  function search(a: Vec3, b: Vec3 | null, hurry: number): Vec3[] {
    const clamp = (p: Vec3) => p.map((n, k) => Math.min(from[k] + ([nx, ny, nz][k] - 1) * cell, Math.max(from[k], n))) as Vec3
    const start = cellOf(clamp(a))
    let end = b ? cellOf(clamp(b)) : -1
    const goal = middleOf(b ? end : start)
    const spent = new Float32Array(grid.length).fill(Infinity)
    const came = new Int32Array(grid.length).fill(-1)
    const done = new Uint8Array(grid.length)
    const open = createHeap()
    spent[start] = 0
    open.push(start, 0)
    for (let at = open.pop(); at !== end && at >= 0; at = open.pop()) {
      if (done[at]) continue
      done[at] = 1
      if (!b && findOutside()[at]) {
        end = at
        break
      }
      const [x, y, z] = [at % nx, Math.floor(at / nx) % ny, Math.floor(at / (nx * ny))]
      for (let dz = -1; dz <= 1; dz++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const [i, j, k] = [x + dx, y + dy, z + dz]
            if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue
            const next = i + nx * (j + ny * k)
            if (done[next]) continue
            const total = spent[at] + Math.sqrt(dx * dx + dy * dy + dz * dz) * cell * COST[grid[next]]
            if (total >= spent[next]) continue
            spent[next] = total
            came[next] = at
            open.push(next, total + hurry * Math.hypot(from[0] + i * cell - goal[0], from[1] + j * cell - goal[1], from[2] + k * cell - goal[2]))
          }
    }
    const way: Vec3[] = []
    for (let at = end; at >= 0; at = came[at]) way.push(middleOf(at))
    return way.reverse()
  }

  /** The way from stop to stop. It first gets out in the open from both: a search for a spot that is closed in goes everywhere else before. */
  function hop(a: Vec3, b: Vec3): Vec3[] {
    const [outA, outB] = [a, b].map((p) => (cellOf(p) < 0 || findOutside()[cellOf(p)] ? [p] : search(p, null, 0)))
    return [...outA, ...search(outA.at(-1)!, outB.at(-1)!, HURRY), ...outB.reverse()]
  }

  /** Cuts out corners that aren't needed, so the way doesn't follow the grid. */
  function pullTight(way: Vec3[]): Vec3[] {
    const kept = [way[0]]
    for (let at = 0; at < way.length - 1; ) {
      let next = way.length - 1
      while (next > at + 1 && worst(between(way[at], way[next], cell / 2)) > worst(way.slice(at, next + 1))) next = at + Math.floor((next - at) * 0.8)
      kept.push(way[next])
      at = next
    }
    return kept
  }

  /** The same way with its points spread evenly. */
  function spread(way: Vec3[], links: number): Vec3[] {
    const lengths = way.slice(1).map((p, i) => distance(p, way[i]))
    const total = lengths.reduce((sum, n) => sum + n, 0)
    let [at, passed] = [0, 0]
    return Array.from({ length: links + 1 }, (_, i) => {
      const goal = (total * i) / links
      while (at < lengths.length - 1 && passed + lengths[at] < goal) passed += lengths[at++]
      const part = lengths[at] ? Math.min(1, (goal - passed) / lengths[at]) : 0
      return add(times(way[at], 1 - part), way[at + 1], part)
    })
  }

  /** The points of the cord being settled that stay at a stop. */
  let held = new Set<number>()
  /** Those and a few on either side, which may lie against a part. */
  let nearHeld = new Set<number>()

  /** Moves a point, sliding along what is in the way. */
  function shift(p: Vec3[], i: number, move: Vec3) {
    if (i < 2 || i > p.length - 3 || held.has(i)) return // the ends stay in their plugs
    const now = holds(p[i])
    const ways = [move, times(move, 0.5), [0, move[1], move[2]], [move[0], 0, move[2]], [move[0], move[1], 0]] as Vec3[]
    const way = ways.find((w) => {
      const then = holds(add(p[i], w))
      return then <= now && (then < CLOSE || (then === CLOSE && nearHeld.has(i)))
    })
    if (way) p[i] = add(p[i], way)
  }

  /** Brings two points nearer to being `apart` from each other. */
  function keep(p: Vec3[], i: number, k: number, apart: number, strength: number) {
    const way = add(p[k], p[i], -1)
    const now = length(way)
    if (now < 1e-6) return
    const by = times(way, ((now - apart) / now) * strength * 0.5)
    shift(p, i, by)
    shift(p, k, times(by, -1))
  }

  /** Puts the nearest point of the cord on each of these, in order, and holds it there. */
  function hold(p: Vec3[], pins: Vec3[]) {
    held = new Set()
    let last = 1
    pins.forEach((pin, k) => {
      let best = last + 1
      for (let i = best; i <= p.length - 2 - (pins.length - k); i++) if (distance(p[i], pin) < distance(p[best], pin)) best = i
      p[best] = pin
      held.add(best)
      last = best
    })
    nearHeld = new Set([...held].flatMap((i) => [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((by) => i + by)))
  }

  /** Lets the way settle like a springy cord: links of a set length that push back against bending. */
  function settle(way: Vec3[], outA: Vec3, outB: Vec3, pins: Vec3[]): Vec3[] {
    const total = way.slice(1).reduce((sum, p, i) => sum + distance(p, way[i]), 0)
    let p = way
    for (let links = Math.max(8, Math.ceil(total / LINK)), tries = 0; ; links += 2, tries++) {
      p = spread(p, links)
      hold(p, pins)
      for (let round = 0; round < ROUNDS; round++) {
        p[1] = add(p[0], outA, LINK)
        p[links - 1] = add(p[links], outB, LINK)
        for (const span of [4, 3, 2]) for (let i = 0; i + span <= links; i++) keep(p, i, i + span, span * LINK, STIFF)
        for (let i = 0; i < links; i++) keep(p, i, i + 1, LINK, 1)
      }
      if (tries === (pins.length ? MOST_HELD_TRIES : MOST_TRIES) || tightest(p) > TIGHTEST) return p
    }
  }

  return {
    isClear: (points) => worst(points) === FREE,
    find(a, outA, b, outB, stops = []) {
      // Far enough out to be clear of the part the port is in.
      const [startA, startB] = [add(a, outA, 2 * LINK), add(b, outB, 2 * LINK)]
      const places = [startA, ...stops.map((s) => s.at), startB]
      /** The points to hold at each stop, in the order the cord gets to them. */
      const pins = stops.map(({ at, along }, i) => {
        if (!along) return [at[1] < floor ? ([at[0], floor, at[2]] as Vec3) : at]
        const isForward = dot(along, add(places[i + 2], places[i], -1)) >= 0
        return [-2, -1, 0, 1, 2].map((k) => add(at, along, (isForward ? k : -k) * LINK))
      })
      const legs = [[startA], ...pins, [startB]]
      const go = stops.length ? hop : (from: Vec3, to: Vec3) => search(from, to, 1)
      const corners = legs.flatMap((leg, i) => (i ? [...pullTight(go(legs[i - 1].at(-1)!, leg[0])).slice(1, -1), ...leg] : leg))
      const way = corners.slice(1).flatMap((corner, i) => between(corners[i], corner, LINK).slice(1))
      const points = [a, add(a, outA, LINK), startA, ...way, add(b, outB, LINK), b]
      return settle(points, outA, outB, pins.flat())
    },
    lay(points) {
      for (let i = 1; i < points.length; i++) for (const p of between(points[i - 1], points[i], cell)) mark(p, FROM_CORDS, CORD)
    },
    clear() {
      for (let i = 0; i < grid.length; i++) if (grid[i] === CORD) grid[i] = FREE
    },
  }
}

/** Numbers in order of cost, cheapest first. */
function createHeap() {
  const items: number[] = []
  const costs: number[] = []
  const swap = (a: number, b: number) => {
    ;[items[a], items[b]] = [items[b], items[a]]
    ;[costs[a], costs[b]] = [costs[b], costs[a]]
  }
  return {
    push(item: number, cost: number) {
      let at = items.push(item) - 1
      costs.push(cost)
      for (let up = (at - 1) >> 1; at > 0 && costs[at] < costs[up]; at = up, up = (at - 1) >> 1) swap(at, up)
    },
    /** -1 when there is nothing left. */
    pop(): number {
      if (!items.length) return -1
      swap(0, items.length - 1)
      const item = items.pop()!
      costs.pop()
      for (let at = 0; ; ) {
        let best = at
        for (const child of [2 * at + 1, 2 * at + 2]) if (child < items.length && costs[child] < costs[best]) best = child
        if (best === at) return item
        swap(at, best)
        at = best
      }
    },
  }
}
