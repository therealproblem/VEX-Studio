import { language, partName, t } from '../core/language.ts'
import type { Part } from '../core/part.ts'
import { alike, type PlacedPart, type Step } from '../core/project.ts'
import type { Plan } from '../core/steps.ts'

/** Such as "Step 4, piece 1: Left wheel". */
export const titleOf = (step: Step, at: number) => 
  t('Step {0}', at + 1) + (step.piece ? t(', piece {0}', step.piece) : '') + (step.name ? t(': {0}', step.name) : '')

/** Such as "4 × 1x1 Connector Pin". */
export const describe = (parts: PlacedPart[], library: Map<string, Part>) =>
  alike(parts)
    .map((same) => `${same.length} × ${partName(library.get(same[0].part)!)}`)
    .join(t(', '))

/** Such as "Steps 4 and 7 don't work yet." Empty if every step works. */
export function brokenSteps({ blocked, floating }: Plan): string {
  const numbers = [...new Set([...blocked.keys(), ...floating.keys()])].sort((a, b) => a - b).map((i) => String(i + 1))
  if (!numbers.length) return ''
  return numbers.length === 1 ? t("Step {0} doesn't work yet.", numbers[0]) : t("Steps {0} don't work yet.", new Intl.ListFormat(language).format(numbers))
}
