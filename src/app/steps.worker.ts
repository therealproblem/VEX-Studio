import { findBlocking, type Blocking } from '../core/blocking.ts'
import { planSplit, type Moves } from '../core/explode.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Step } from '../core/project.ts'
import { checkSteps, planSteps, type Plan } from '../core/steps.ts'

export interface StepsRequest {
  id: number
  /** Left out when only the steps changed since the last request. */
  model?: { parts: PlacedPart[]; shapes: Part[] }
  /** Steps the user has changed. Without them the steps are worked out from the parts. */
  steps?: Step[]
}
export interface StepsAnswer {
  id: number
  plan: Plan
  moves: Moves
}

/** Kept between requests, because finding out what blocks what takes the longest. */
let model: { parts: PlacedPart[]; library: Map<string, Part>; blocking: Blocking }

addEventListener('message', ({ data }: MessageEvent<StepsRequest>) => {
  if (data.model) {
    const { parts, shapes } = data.model
    const library = new Map(shapes.map((s) => [s.id, s]))
    model = { parts, library, blocking: findBlocking(parts, library) }
  }
  const { parts, library, blocking } = model
  const plan = data.steps ? checkSteps(data.steps, parts, library, blocking) : planSteps(parts, library, blocking)
  const answer: StepsAnswer = { id: data.id, plan, moves: planSplit(plan, parts, library) }
  postMessage(answer)
})
