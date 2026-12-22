import type { Step } from './project.ts'

/** Whether every part is in one step at most, and every piece is finished before it is joined on, once. */
export function areSound(steps: Step[], ids: Set<number>): boolean {
  const waiting = new Set(ids)
  const started = new Set<number>()
  const joined = new Set<number>()
  for (const { piece, parts, joins } of steps) {
    if (joined.has(piece)) return false
    if (joins === undefined ? !parts.length : parts.length || !joins || joins === piece || !started.has(joins) || joined.has(joins)) return false
    if (!parts.every((id) => waiting.delete(id))) return false
    if (joins !== undefined) joined.add(joins)
    started.add(piece)
  }
  return [...started].every((piece) => !piece || joined.has(piece))
}

/** Takes parts out of the steps, along with any step that leaves nothing to do. */
export function dropFromSteps(steps: Step[], ids: Set<number>): Step[] {
  let kept = steps.map((s) => ({ ...s, parts: s.parts.filter((id) => !ids.has(id)) }))
  for (let before = Infinity; kept.length < before; ) {
    before = kept.length
    kept = kept.filter((s) => (s.joins === undefined ? s.parts.length : kept.some((other) => other.piece === s.joins)))
  }
  return kept
}

// Each edit returns the new steps, or null where it can't be done.

export function moveStep(steps: Step[], at: number, by: 1 | -1): Step[] | null {
  if (!steps[at] || !steps[at + by]) return null
  const next = steps.with(at, steps[at + by]).with(at + by, steps[at])
  return areSound(next, new Set(steps.flatMap((s) => s.parts))) ? next : null
}

/** Adds a step's parts to the step before it. */
export function mergeStep(steps: Step[], at: number): Step[] | null {
  const [into, from] = [steps[at - 1], steps[at]]
  if (!into || !from || into.piece !== from.piece || into.joins !== undefined || from.joins !== undefined) return null
  return steps.toSpliced(at - 1, 2, { ...from, ...into, parts: [...into.parts, ...from.parts] })
}

/** Moves some of a step's parts to a new step right after it. */
export function splitStep(steps: Step[], at: number, ids: Set<number>): Step[] | null {
  const step = steps[at]
  const [stay, go] = [false, true].map((isGoing) => step?.parts.filter((id) => ids.has(id) === isGoing) ?? [])
  return stay.length && go.length ? steps.toSpliced(at, 1, { ...step, parts: stay }, { piece: step.piece, parts: go }) : null
}
