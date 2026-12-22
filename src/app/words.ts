import type { Part } from '../core/part.ts'
import { alike, type PlacedPart, type Step } from '../core/project.ts'
import type { Plan } from '../core/steps.ts'

/** Such as "Step 4, piece 1: Left wheel". */
export const titleOf = (step: Step, at: number) => `Step ${at + 1}${step.piece ? `, piece ${step.piece}` : ''}${step.name ? `: ${step.name}` : ''}`

/** Such as "4 × 1x1 Connector Pin". */
export const describe = (parts: PlacedPart[], library: Map<string, Part>) =>
  alike(parts)
    .map((same) => `${same.length} × ${library.get(same[0].part)!.name}`)
    .join(', ')

/** Such as "Steps 4 and 7 don't work yet." Empty if every step works. */
export function brokenSteps({ blocked, floating }: Plan): string {
  const numbers = [...new Set([...blocked.keys(), ...floating.keys()])].sort((a, b) => a - b).map((i) => String(i + 1))
  if (!numbers.length) return ''
  return numbers.length === 1 ? `Step ${numbers[0]} doesn't work yet.` : `Steps ${new Intl.ListFormat('en').format(numbers)} don't work yet.`
}
