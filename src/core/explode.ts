import { CLEARANCE, spanAlong, type Move } from './blocking.ts'
import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'
import { findJoints, inWorld, type Joint } from './snap.ts'
import type { Plan } from './steps.ts'
import { findStretched } from './stretch.ts'
import { add, cross, dot, length, times, type Vec3 } from './vec.ts'

/** Space left between parts that would otherwise end up inside each other. Millimetres. */
const GAP = 3
/** How much further to move whole sections apart if parts between them don't fit. Millimetres. */
const SPREADS = [0, 20, 40, 80]
/** How much further to pull a single step's parts off, compared to the size of what they come off, so that it shows. */
const PULL = 0.15
/** From the middle of a layer to just outside a beam's surface, so that a plug shows at both ends of the hole. Millimetres. */
const PLUG = 3.1
const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

/** What moves each part, and during which step: its own way out, and that of the part it hangs on. */
export type Moves = Map<number, { step: number; by: Vec3 }[]>
/** Lowest and highest point along x, y and z. */
type Box = [number, number][]

const total = (list: { by: Vec3 }[]) => list.reduce<Vec3>((sum, m) => add(sum, m.by), [0, 0, 0])
const touches = (a: Box, b: Box, gap: number) => a.every(([low, high], k) => low < b[k][1] + gap && high > b[k][0] - gap)

/** Gives a function that moves parts out: those of every step, or only what step `only` adds to what stands there by then. */
function splitter({ steps, partsOff, piecesOff }: Plan, parts: PlacedPart[], library: Map<string, Part>) {
  const byId = new Map(parts.map((p) => [p.id, p]))
  /** Each two parts that hold each other: at a joint, or a tire and what it is stretched around. */
  const holds = [
    ...findJoints(parts, library).map(({ male, female }) => [male[0], female[0]]),
    ...[...findStretched(parts, library)].flatMap(([tire, { around }]) => around.map((other) => [tire, other])),
  ]
  const holdsOf = new Map(parts.map((p) => [p.id, [] as number[]]))
  holds.forEach((pair, i) => pair.forEach((id) => holdsOf.get(id)!.push(i)))

  const homes = new Map<number, Box>()
  /** Where a part is when built. */
  function homeOf(id: number) {
    const placed = byId.get(id)!
    const box = homes.get(id) ?? AXES.map((axis) => spanAlong(placed, library.get(placed.part)!, axis))
    homes.set(id, box)
    return box
  }

  return (spread: number, only?: number): { moves: Moves; fits: () => boolean } => {
    const moves: Moves = new Map()
    const span = (id: number, dir: Vec3) => {
      const moved = dot(total(moves.get(id)!), dir)
      return spanAlong(byId.get(id)!, library.get(byId.get(id)!.part)!, dir).map((v) => v + moved) as [number, number]
    }
    /** Where each part has got to so far. */
    const boxes = new Map<number, Box>()
    const boxOf = (id: number) => {
      const by = total(moves.get(id)!)
      const box = boxes.get(id) ?? homeOf(id).map(([low, high], k) => [low + by[k], high + by[k]] as [number, number])
      boxes.set(id, box)
      return box
    }

    function moveOut(group: number[], off: Move, step: number, placed: Set<number>) {
      const { dir } = off
      const near = [...new Set(group.flatMap((id) => holdsOf.get(id)!))].sort((a, b) => a - b).map((i) => holds[i])
      const holders = near.flatMap(([a, b]) => (group.includes(a) && placed.has(b) ? [b] : group.includes(b) && placed.has(a) ? [a] : []))
      const others = [...placed].map(boxOf)
      const size = others.length && Math.max(...AXES.map((_, k) => Math.max(...others.map((box) => box[k][1])) - Math.min(...others.map((box) => box[k][0]))))
      const isPull = only !== undefined && !(holders.length && moves.get(holders[0])!.length)
      // It goes wherever the part it hangs on goes.
      if (holders.length) for (const id of group) moves.get(id)!.push(...moves.get(holders[0])!)
      for (const id of group) boxes.delete(id)
      // Then out along its own way: clear of what holds it, and past anything already standing there.
      const back = Math.min(...group.map((id) => span(id, dir)[0]))
      const holdsMore = near.some((pair) => !pair.every((n) => group.includes(n) || placed.has(n)))
      let distance = Math.max(off.travel, ...holders.map((h) => span(h, dir)[1] - back + CLEARANCE)) + (isPull ? size * PULL : holdsMore && off.room === Infinity ? spread : 0)
      const own = group.map(boxOf)
      const movedOut = () => own.map((box) => box.map(([low, high], k) => [low + dir[k] * distance, high + dir[k] * distance]) as Box)
      let moved = movedOut()
      for (let i = 0; distance < off.room && i < others.length; i++) {
        if (!moved.some((box) => touches(box, others[i], GAP))) continue
        const far = AXES.reduce((sum, _, k) => sum + Math.max(dir[k] * others[i][k][0], dir[k] * others[i][k][1]), 0)
        distance = Math.max(distance + 1, far - back + CLEARANCE)
        moved = movedOut()
        i = -1 // it may now touch one that was clear before
      }
      for (const id of group) {
        moves.get(id)!.push({ step, by: times(dir, Math.min(distance, off.room)) })
        boxes.delete(id)
      }
    }

    const built = new Map<number, Set<number>>()
    steps.slice(0, only === undefined ? undefined : only + 1).forEach((step, i) => {
      const comesOff = only === undefined || i === only
      const placed = built.get(step.piece) ?? new Set()
      built.set(step.piece, placed)
      if (step.joins !== undefined) {
        const group = [...built.get(step.joins)!]
        const off = piecesOff.get(step.joins)
        if (off && comesOff) moveOut(group, off, i, placed)
        for (const id of group) placed.add(id)
      }
      for (const id of step.parts) {
        const off = partsOff.get(id)
        moves.set(id, [])
        if (off && comesOff) moveOut([id], off, i, placed)
        placed.add(id)
      }
    })
    const all = () => [...moves.keys()].map(boxOf)
    return { moves, fits: () => !all().some((a, i, boxes) => boxes.some((b, k) => k > i && touches(a, b, 0))) }
  }
}

/** Works out where every part goes when the model is split apart, so that they all end up clear of each other. */
export function planSplit(plan: Plan, parts: PlacedPart[], library: Map<string, Part>): Moves {
  const layOut = splitter(plan, parts, library)
  let moves: Moves = new Map()
  for (const spread of SPREADS) {
    const layout = layOut(spread)
    moves = layout.moves
    if (layout.fits()) break
  }

  return moves
}

/** For each step, how to pull just its new parts off what they go on. */
export function planPulls(plan: Plan, parts: PlacedPart[], library: Map<string, Part>): Moves[] {
  const layOut = splitter(plan, parts, library)
  return plan.steps.map((_, i) => layOut(0, i).moves)
}

/**
 * How far each of `ids` has moved for an amount from 0 (built) to 1 (all apart), looking at the build up to step `last`.
 * Parts leave one step at a time, last step first, so they never pass through anything that is still in place.
 */
export function movedBy(moves: Moves, ids: Iterable<number>, last: number, amount: number): Map<number, Vec3> {
  if (!amount) return new Map([...ids].map((id) => [id, [0, 0, 0]]))
  const lists = [...ids].map((id) => [id, moves.get(id)!.filter((m) => m.step <= last)] as const)
  const moving = [...new Set(lists.flatMap(([, list]) => list.map((m) => m.step)))].sort((a, b) => b - a)
  const progress = new Map(moving.map((step, turn) => [step, Math.min(1, Math.max(0, amount * moving.length - turn))]))
  return new Map(
    lists.map(([id, list]) => {
      const sum: Vec3 = [0, 0, 0]
      for (const { step, by } of list) {
        const part = progress.get(step)!
        if (part) for (let k = 0; k < 3; k++) sum[k] += by[k] * part
      }
      return [id, sum]
    }),
  )
}

/** Something round that shows where a part goes: a line to its hole, or a plug that fills the hole so it can be told from its neighbours. */
export interface Guide {
  ends: [Vec3, Vec3]
  /** Only plugs have this: the part that goes in the hole, and the part with the hole. */
  plugs?: [number, number]
}

/** Guides for joints that have been pulled apart, from one half to the other. `parts` are where they are when built. */
export function guidesFor(joints: Joint[], parts: Map<number, PlacedPart>, moved: Map<number, Vec3>, library: Map<string, Part>): Guide[] {
  return joints.flatMap(({ male, female }): Guide[] => {
    const [from, to] = [moved.get(male[0]), moved.get(female[0])]
    if (!from || !to) return []
    const placed = parts.get(male[0])!
    const { at, dir } = inWorld(library.get(placed.part)!.connectors[male[1]], placed)
    const gap = add(to, from, -1)
    // A part held in two places may have moved sideways from one of them. A slanted line would only confuse.
    if (length(gap) < 1 || length(cross(gap, dir)) > 0.1) return []
    const line: Guide = { ends: [add(at, from), add(at, to)] }
    const holder = parts.get(female[0])!
    const hole = inWorld(library.get(holder.part)!.connectors[female[1]], holder)
    if (hole.kind === 'tire') return [line]
    const middle = add(hole.at, to)
    const reach = hole.thin ? 0.4 : PLUG
    return [line, { ends: [add(middle, hole.dir, hole.through || hole.thin ? -reach : 0), add(middle, hole.dir, reach)], plugs: [male[0], female[0]] }]
  })
}
