import { tieOf } from '../core/anchors.ts'
import { BRAIN, LENGTHS, type Fit } from '../core/cables.ts'
import { language, partName, t } from '../core/language.ts'
import type { Part } from '../core/part.ts'
import { alike, type Cable, type PlacedPart, type Project, type Step } from '../core/project.ts'
import type { Plan } from '../core/steps.ts'

/** Such as "Step 4, piece 1: Left wheel". */
export const titleOf = (step: Step, at: number) => 
  t('Step {0}', at + 1) + (step.piece ? t(', piece {0}', step.piece) : '') + (step.name ? t(': {0}', step.name) : '')

/** Such as "4 × 1x1 Connector Pin". */
export const describe = (parts: PlacedPart[], library: Map<string, Part>) =>
  alike(parts)
    .map((same) => `${same.length} × ${partName(library.get(same[0].part)!)}`)
    .join(t(', '))

/** What is wrong with a cable's length, or nothing. */
export function cableTrouble({ id, ends, rope }: Cable, { parts }: Project, fits: Map<number, Fit>, library: Map<string, Part>): string {
  const fit = fits.get(id)
  if (!fit) return ''
  const { needs, size, snag } = fit
  if (snag) {
    const name = partName(library.get(rope!)!)
    if (snag === 'far') return t('The {0} would have to stretch too far. Move its ends closer or take a larger one.', name)
    if (snag === 'near') return t('The {0} is loose. Move its ends apart or take a smaller one.', name)
    return tieOf(rope!) === 'belt' ? t('The {0} would come off, because its pulleys are not in line.', name) : t('The {0} would slip off, because it pulls along what it is on.', name)
  }
  if (rope) return tieOf(rope) === 'rope' && needs! > size! ? t('The {0} is too short. Its ends are {1} mm apart, but it is only {2} mm long.', partName(library.get(rope)!), needs!, size!) : ''
  const other = parts.find((p) => p.part !== BRAIN && ends.some((end) => end.part === p.id))!
  const to = partName(library.get(other.part)!)
  if (needs === null) return size ? '' : t("The cable to {0} can't get there without going through a part. Move something, or pick the cable's length yourself.", to)
  if (size === null) return t('The cable to {0} must be about {1} mm long, but the longest is {2} mm.', to, needs, LENGTHS.at(-1)!)
  return size < needs ? t('The {2} mm cable to {0} is too short. It must be about {1} mm long.', to, needs, size) : ''
}

/** Such as "Steps 4 and 7 don't work yet." Empty if every step works. */
export function brokenSteps({ blocked, floating }: Plan): string {
  const numbers = [...new Set([...blocked.keys(), ...floating.keys()])].sort((a, b) => a - b).map((i) => String(i + 1))
  if (!numbers.length) return ''
  return numbers.length === 1 ? t("Step {0} doesn't work yet.", numbers[0]) : t("Steps {0} don't work yet.", new Intl.ListFormat(language).format(numbers))
}
