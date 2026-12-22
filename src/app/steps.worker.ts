import { planSplit, type Moves } from '../core/explode.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart } from '../core/project.ts'
import { planSteps, type Plan } from '../core/steps.ts'

export interface StepsRequest {
  parts: PlacedPart[]
  shapes: Part[]
}
export interface StepsAnswer {
  plan: Plan
  moves: Moves
}

addEventListener('message', ({ data }: MessageEvent<StepsRequest>) => {
  const library = new Map(data.shapes.map((s) => [s.id, s]))
  const plan = planSteps(data.parts, library)
  const answer: StepsAnswer = { plan, moves: planSplit(plan.steps, data.parts, library) }
  postMessage(answer)
})
