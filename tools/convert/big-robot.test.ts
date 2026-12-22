import { existsSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { findBlocking } from '../../src/core/blocking.ts'
import { planSplit } from '../../src/core/explode.ts'
import type { Part } from '../../src/core/part.ts'
import { checkSteps, planSteps } from '../../src/core/steps.ts'
import { bigRobot } from '../big-robot.ts'

const folder = 'vex-cad/parts'

// Takes about 2 seconds. It was half a minute before parts out of each other's reach were told apart early.
test.skipIf(!existsSync(`${folder}/index.json`))('2,015 parts get steps that work, in reasonable time', { timeout: 15_000 }, () => {
  const { parts } = bigRobot()
  const library = new Map<string, Part>([...new Set(parts.map((p) => p.part))].map((id) => [id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))]))
  const blocking = findBlocking(parts, library)
  const plan = planSteps(parts, library, blocking)
  expect([parts.length, plan.stuck, plan.loose]).toEqual([2015, [], []])
  expect(plan.steps.flatMap((s) => s.parts).sort((a, b) => a - b)).toEqual(parts.map((p) => p.id))
  const { blocked, floating } = checkSteps(plan.steps, parts, library, blocking)
  expect([blocked.size, floating.size]).toEqual([0, 0])
  expect(planSplit(plan, parts, library).size).toBe(2015)
})
