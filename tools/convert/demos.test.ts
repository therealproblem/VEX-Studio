import { existsSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import type { Part } from '../../src/core/part.ts'
import { parseProject } from '../../src/core/project.ts'
import { checkSteps } from '../../src/core/steps.ts'

const folder = 'vex-cad/parts'

// The demos come with steps that follow the way VEX builds these robots: in pieces that are finished first and then joined on.
test.skipIf(!existsSync(`${folder}/index.json`)).each([
  ['basebot', {}],
  // The brain on its corner connectors is set down on the chassis, under the arm.
  ['clawbot', { 2: [0, 1, 0] }],
  // Each tower is pushed on to the inside of a drive side, with the other drive side further on, and a beam on towards the brain.
  // The arm is then set between the towers, where only the shaft of the step after it holds it.
  ['clawbot-gen1', { 4: [0, 0, -1], 5: [0, 0, 1], 6: [-1, 0, 0] }],
  ['drive-base-gen1', {}],
])('every step saved with the %s demo works', { timeout: 15_000 }, (robot, pushedOn) => {
  const { parts, steps } = parseProject(readFileSync(`src/demos/${robot}.json`, 'utf8'))
  const library = new Map<string, Part>([...new Set(parts.map((p) => p.part))].map((id) => [id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))]))
  const plan = checkSteps(steps!, parts, library)
  expect(plan).toMatchObject({ steps, blocked: new Map(), floating: new Map(), loose: [], stuck: [] })
  // The pieces that can't leave in a straight line come off a short way, and are lifted out from there.
  const short = [...plan.piecesOff].filter(([, off]) => off.room < Infinity)
  expect(Object.fromEntries(short.map(([piece, off]) => [piece, off.dir]))).toEqual(pushedOn)
  for (const [, off] of short) expect(off.travel).toBeLessThan(off.room)
})
