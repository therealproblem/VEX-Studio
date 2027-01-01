import { findBlocking, type Blocking, type Move } from './blocking.ts'
import { dropFromSteps } from './edit-steps.ts'
import type { Part } from './part.ts'
import type { PlacedPart, Step } from './project.ts'

export interface Plan {
  steps: Step[]
  /** How each part comes off again. Left out for the part a piece starts from, and for any that can't. */
  partsOff: Map<number, Move>
  /** The same for each finished piece that gets joined on. */
  piecesOff: Map<number, Move>
  /** Parts that hold each other in place, so no order was found for them. They are all in the first step. */
  stuck: number[]
  /** Parts not joined to the robot, directly or through others. */
  loose: number[]
  /** By step: new parts that can't get in past what is already there. Only happens in steps the user changed. */
  blocked: Map<number, number[]>
  /** By step: new parts with nothing to attach to yet. Only happens in steps the user changed. */
  floating: Map<number, number[]>
}

/** The parts of the piece being worked on once step `last` is done. */
export function builtBy(steps: Step[], last: number): Set<number> {
  const partsOf = (piece: number): number[] =>
    steps.slice(0, last + 1).flatMap((s) => (s.piece !== piece ? [] : s.joins === undefined ? s.parts : partsOf(s.joins)))
  return new Set(steps.length ? partsOf(steps[last].piece) : [])
}

/** What step `at` adds: its own new parts, or all of the piece it joins on. */
export function addedIn(steps: Step[], at: number): Set<number> {
  const { parts, joins } = steps[at]
  return joins === undefined ? new Set(parts) : builtBy(steps, steps.findLastIndex((s) => s.piece === joins))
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

/** Which parts are joined to which, leaving out parts that aren't in the library. */
function setUp(parts: PlacedPart[], library: Map<string, Part>, blocking?: Blocking) {
  const known = parts.filter((p) => library.has(p.part))
  const found = blocking ?? findBlocking(known, library)
  return { byId: new Map(known.map((p) => [p.id, p])), blocking: found, links: found.joined }
}

/**
 * Works out a build order by taking the finished model apart and reversing it. A part may come off once nothing is in
 * its way and what stays behind still holds together, so in the build every new part has something to attach to. Parts in `late` go
 * on after the others wherever that works.
 */
export function planSteps(parts: PlacedPart[], library: Map<string, Part>, known?: Blocking, late = new Set<number>()): Plan {
  const { byId, blocking, links } = setUp(parts, library, known)
  const all = new Set(byId.keys())
  const partsOff = new Map<number, Move>()
  const piecesOff = new Map<number, Move>()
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
      for (const [id, d] of depths(startOf(group), group, links)) depth.set(id, d + i * 1e6 + (late.has(id) ? 1e12 : 0))
    })
    const order = [...ids].sort((a, b) => depth.get(b)! - depth.get(a)! || b - a)
    const left = new Set(ids)
    const steps: Step[] = []

    while (left.size) {
      if (left.size === 1) {
        steps.push({ piece, parts: [...left] })
        break
      }
      const holding = holdingTogether(left, links)
      const ready = new Map<number, Move>()
      let first: number | undefined
      for (const id of order) {
        // Once one part is found, only look for others that match it.
        if (first !== undefined && (lookOf(id) !== lookOf(first) || depth.get(id) !== depth.get(first))) continue
        if (!left.has(id) || holding.has(id)) continue
        const off = blocking.wayOut(new Set([id]), left)
        if (!off) continue
        first ??= id
        ready.set(id, off)
      }

      if (first !== undefined) {
        const taken: number[] = []
        for (const [id, off] of ready) {
          if (taken.length === MOST_IN_STEP || left.size === 1) break
          if (taken.length && holdingTogether(left, links).has(id)) continue
          if (taken.some((t) => links.get(id)!.has(t))) continue
          taken.push(id)
          partsOff.set(id, off)
          left.delete(id)
        }
        // Lowest id first, so the parts list reads in the order they were placed.
        steps.push({ piece, parts: taken.sort((a, b) => a - b) })
        continue
      }

      const group = smallestPiece(left)
      if (!group) {
        stuck.push(...culprits(left))
        steps.push({ piece, parts: [...left] })
        break
      }
      const joins = ++pieces
      piecesOff.set(joins, group.off)
      steps.push({ piece, parts: [], joins }, ...takeApart(group.ids, joins))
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
  return { steps, partsOff, piecesOff, stuck, loose: looseParts(links), blocked: new Map(), floating: new Map() }
}

const looseParts = (links: Map<number, Set<number>>) => groups(new Set(links.keys()), links).slice(1).flatMap((g) => [...g])

/**
 * Checks steps the user has changed. Works out again how every part comes off, and lists the parts that can't be added
 * where they are now. Parts placed since the steps were changed go last, in the order the app would build them.
 */
export function checkSteps(changed: Step[], parts: PlacedPart[], library: Map<string, Part>, known?: Blocking): Plan {
  const { byId, blocking, links } = setUp(parts, library, known)
  const steps = dropFromSteps(changed, new Set(parts.map((p) => p.id).filter((id) => !byId.has(id))))
  const listed = new Set(steps.flatMap((s) => s.parts))
  const added = new Set([...byId.keys()].filter((id) => !listed.has(id)))
  if (added.size) {
    const all = planSteps(parts, library, blocking, added).steps
    steps.push(...all.map((s) => ({ piece: 0, parts: s.parts.filter((id) => added.has(id)) })).filter((s) => s.parts.length))
  }

  const plan: Plan = { steps, partsOff: new Map(), piecesOff: new Map(), stuck: [], loose: looseParts(links), blocked: new Map(), floating: new Map() }
  /** Which joined-up section of the finished model each part belongs to. */
  const section = new Map(groups(new Set(byId.keys()), links).flatMap((g, i) => [...g].map((id) => [id, i] as const)))
  const built = new Map<number, Set<number>>()
  const arrivingIn = (step: Step) => (step.joins === undefined ? step.parts : [...built.get(step.joins)!])
  steps.forEach((step, i) => {
    const before = built.get(step.piece) ?? new Set()
    const arriving = arrivingIn(step)
    const after = new Set([...before, ...arriving])
    built.set(step.piece, after)

    // Sections that hold together. One that arrives on its own floats, if the rest of its section is already there. A finished
    // piece may be held in place for the next step, whose parts then fasten it: an arm between its towers, for the shaft through all.
    // A single part can go in the step of what fastens it instead.
    const together = groups(after, links)
    const isHeld = step.joins !== undefined && steps[i + 1]?.piece === step.piece
    const fastened = isHeld ? groups(new Set([...after, ...arrivingIn(steps[i + 1])]), links) : together
    const present = new Set([...before].map((id) => section.get(id)))
    const floating: number[] = []
    for (const group of together) {
      const [first] = group
      if ([...fastened.find((whole) => whole.has(first))!].some((id) => before.has(id))) continue
      const own = section.get(first)
      if (present.has(own)) floating.push(...group)
      present.add(own)
    }
    if (floating.length) plan.floating.set(i, floating)

    const left = new Set(after)
    if (step.joins !== undefined) {
      const off = wayOutTogether(new Set(arriving), left, blocking)
      if (off) plan.piecesOff.set(step.joins, off)
      else if (before.size) plan.blocked.set(i, arriving)
      return
    }
    // Take the new parts off again, last one first.
    let waiting = arriving.toReversed()
    for (let tried = Infinity; waiting.length < tried; ) {
      tried = waiting.length
      waiting = waiting.filter((id) => {
        if (left.size === 1) return false
        const off = blocking.wayOut(new Set([id]), left)
        if (!off) return true
        plan.partsOff.set(id, off)
        left.delete(id)
        return false
      })
    }
    if (waiting.length) plan.blocked.set(i, waiting)
  })
  return plan
}

/** How a finished piece comes off the rest: straight on, in the first direction in which nothing outside it is in its way. */
function wayOutTogether(group: Set<number>, left: Set<number>, blocking: Blocking): Move | null {
  const outside = [...left].filter((id) => !group.has(id))
  if (!outside.length) return null
  for (const start of group)
    for (const dir of blocking.directions(start))
      if (![...group].some((id) => outside.some((other) => blocking.blockers(id, dir).has(other)))) return { dir, travel: blocking.travelOf(group, dir, left), room: Infinity }
  // Failing that, a short way off what it is on, and on from there another way.
  return blocking.wayOut(group, left)
}
