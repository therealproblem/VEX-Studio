import { findBlocking, type Move } from './blocking.ts'
import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'

export interface Step {
  /** 0 is the robot. Other numbers are smaller pieces, built on their own and then joined on. */
  piece: number
  /** The new parts. The one each piece starts from has nothing to come off. */
  parts: { id: number; off: Move | null }[]
  /** Instead of new parts: joins a finished piece on. */
  joins?: { piece: number; off: Move }
}

export interface Plan {
  steps: Step[]
  /** Parts that hold each other in place, so no order was found for them. They are all in the first step. */
  stuck: number[]
  /** Parts not joined to the robot, directly or through others. */
  loose: number[]
}

/** The parts of the piece being worked on once step `last` is done. */
export function builtBy(steps: Step[], last: number): Set<number> {
  const partsOf = (piece: number): number[] =>
    steps.slice(0, last + 1).flatMap((s) => (s.piece !== piece ? [] : s.joins ? partsOf(s.joins.piece) : s.parts.map((p) => p.id)))
  return new Set(steps.length ? partsOf(steps[last].piece) : [])
}

/** The most matching parts to add in one step. */
const MOST_IN_STEP = 8

/** Splits parts into groups that are joined together, largest first. */
function groups(ids: Set<number>, links: Map<number, Set<number>>): Set<number>[] {
  const found: Set<number>[] = []
  const seen = new Set<number>()
  for (const first of ids) {
    if (seen.has(first)) continue
    const group = new Set([first])
    for (const id of group) for (const next of links.get(id)!) if (ids.has(next)) group.add(next)
    for (const id of group) seen.add(id)
    found.push(group)
  }
  return found.sort((a, b) => b.size - a.size)
}

/** Steps along joints from `start` to every part in `within`. */
function depths(start: number, within: Set<number>, links: Map<number, Set<number>>): Map<number, number> {
  const depth = new Map([[start, 0]])
  for (const [id, d] of depth) for (const next of links.get(id)!) if (within.has(next) && !depth.has(next)) depth.set(next, d + 1)
  return depth
}

/** Parts whose removal would leave the rest in more pieces than before. */
function holdingTogether(ids: Set<number>, links: Map<number, Set<number>>): Set<number> {
  const order = new Map<number, number>()
  const earliest = new Map<number, number>()
  const holding = new Set<number>()
  const visit = (id: number, from: number | null) => {
    order.set(id, order.size)
    earliest.set(id, order.get(id)!)
    let branches = 0
    for (const next of links.get(id)!) {
      if (!ids.has(next) || next === from) continue
      if (order.has(next)) {
        earliest.set(id, Math.min(earliest.get(id)!, order.get(next)!))
        continue
      }
      branches++
      visit(next, id)
      earliest.set(id, Math.min(earliest.get(id)!, earliest.get(next)!))
      if (from !== null && earliest.get(next)! >= order.get(id)!) holding.add(id)
    }
    if (from === null && branches > 1) holding.add(id)
  }
  for (const id of ids) if (!order.has(id)) visit(id, null)
  return holding
}

/**
 * Works out a build order by taking the finished model apart and reversing it. A part may come off once nothing is in
 * its way and what stays behind still holds together, so in the build every new part has something to attach to.
 */
export function planSteps(parts: PlacedPart[], library: Map<string, Part>): Plan {
  const known = parts.filter((p) => library.has(p.part))
  const byId = new Map(known.map((p) => [p.id, p]))
  const blocking = findBlocking(known, library)
  const links = new Map(known.map((p) => [p.id, new Set<number>()]))
  for (const { male, female } of blocking.joints) {
    links.get(male[0])!.add(female[0])
    links.get(female[0])!.add(male[0])
  }
  const all = new Set(byId.keys())
  const stuck: number[] = []
  let pieces = 0

  const lookOf = (id: number) => `${byId.get(id)!.part} ${byId.get(id)!.color ?? ''}`
  const isPin = (id: number) => library.get(byId.get(id)!.part)!.connectors.every((c) => c.kind === 'pin')

  /** The best part to start from: in the middle of things, with plenty joined to it, and not a pin. */
  function startOf(group: Set<number>): number {
    const candidates = [...group].filter((id) => !isPin(id))
    const score = (id: number) => [Math.max(...depths(id, group, links).values()), -links.get(id)!.size, id]
    return (candidates.length ? candidates : [...group])
      .map((id) => ({ id, score: score(id) }))
      .sort((a, b) => a.score[0] - b.score[0] || a.score[1] - b.score[1] || a.score[2] - b.score[2])[0].id
  }

  /** Takes a piece apart. Returns its steps in the order things come off. */
  function takeApart(ids: Set<number>, piece: number): Step[] {
    const depth = new Map<number, number>()
    // Work inwards from the outermost parts. Anything not joined to the main group comes off before it.
    groups(ids, links).forEach((group, i) => {
      for (const [id, d] of depths(startOf(group), group, links)) depth.set(id, d + i * 1e6)
    })
    const order = [...ids].sort((a, b) => depth.get(b)! - depth.get(a)! || b - a)
    const left = new Set(ids)
    const steps: Step[] = []

    while (left.size) {
      if (left.size === 1) {
        steps.push({ piece, parts: [{ id: [...left][0], off: null }] })
        break
      }
      const holding = holdingTogether(left, links)
      const ready = new Map<number, Move>()
      let first: number | undefined
      for (const id of order) {
        // Once one part is found, only look for others that match it.
        if (first !== undefined && (lookOf(id) !== lookOf(first) || depth.get(id) !== depth.get(first))) continue
        if (!left.has(id) || holding.has(id)) continue
        const off = blocking.wayOut(id, left)
        if (!off) continue
        first ??= id
        ready.set(id, off)
      }

      if (first !== undefined) {
        const taken: Step['parts'] = []
        for (const [id, off] of ready) {
          if (taken.length === MOST_IN_STEP || left.size === 1) break
          if (taken.length && holdingTogether(left, links).has(id)) continue
          if (taken.some((t) => links.get(id)!.has(t.id))) continue
          taken.push({ id, off })
          left.delete(id)
        }
        // Lowest id first, so the parts list reads in the order they were placed.
        steps.push({ piece, parts: taken.sort((a, b) => a.id - b.id) })
        continue
      }

      const group = smallestPiece(left)
      if (!group) {
        stuck.push(...culprits(left))
        steps.push({ piece, parts: [...left].map((id) => ({ id, off: null })) })
        break
      }
      const joins = { piece: ++pieces, off: group.off }
      steps.push({ piece, parts: [], joins }, ...takeApart(group.ids, joins.piece))
      for (const id of group.ids) left.delete(id)
    }
    return steps
  }

  /** The smallest group that can leave together when nothing can leave alone. */
  function smallestPiece(left: Set<number>): { ids: Set<number>; off: Move } | null {
    let best: { ids: Set<number>; off: Move; rank: number } | null = null
    for (const start of left) {
      for (const dir of blocking.directions(start)) {
        const ids = new Set([start])
        for (let before = 0; before < ids.size && ids.size < left.size; ) {
          before = ids.size
          // Whatever is in the way comes along, and so does anything that would be left hanging.
          for (const id of ids) for (const b of blocking.blockers(id, dir)) if (left.has(b)) ids.add(b)
          const rest = groups(new Set([...left].filter((id) => !ids.has(id))), links)
          for (const hanging of rest.slice(1)) if ([...hanging].some((h) => [...links.get(h)!].some((n) => ids.has(n)))) for (const h of hanging) ids.add(h)
        }
        if (ids.size === left.size) continue
        // A piece that holds together beats a smaller one that doesn't.
        const rank = ids.size + (groups(ids, links).length > 1 ? 1e6 : 0)
        if (best && rank >= best.rank) continue
        best = { ids, rank, off: { dir, travel: blocking.travelOf(ids, dir, left), room: Infinity } }
      }
    }
    return best
  }

  /** Pairs that block each other whichever way they go, such as two parts in the same place. Failing that, everything. */
  function culprits(left: Set<number>): number[] {
    const found = [...left].filter((id) => {
      const [first, ...others] = blocking.directions(id).map((dir) => blocking.blockers(id, dir))
      return [...first].some((b) => left.has(b) && others.every((o) => o.has(b)))
    })
    return found.length ? found : [...left]
  }

  const steps = takeApart(all, 0).reverse()
  const loose = groups(all, links).slice(1).flatMap((g) => [...g])
  return { steps, stuck, loose }
}
