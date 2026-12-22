import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { Cable, Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

test('cables go around the parts of a whole robot, and look the same in every step', async ({ page }, info) => {
  const drivetrain: Project = JSON.parse(await readFile('e2e/drivetrain.json', 'utf8'))
  const [BRAIN, COLOR, BUMPER] = [101, 102, 103]
  const cable = (id: number, port: number, to: number): Cable => ({ id, ends: [{ part: BRAIN, port }, { part: to, port: 0 }] })
  const project: Project = {
    ...drivetrain,
    parts: [
      ...drivetrain.parts,
      { id: BRAIN, part: '228-2540', position: [69.85, 72, -92], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
      { id: COLOR, part: '228-3012', position: [69.85, 60, 60], rotation: [0, 0, 0, 1] },
      { id: BUMPER, part: '228-2677', position: [69.85, 100, -92], rotation: [0, 0, 0, 1] },
    ],
    cables: [cable(201, 0, 5), cable(202, 6, 21), cable(203, 3, COLOR), cable(204, 9, BUMPER)],
  }
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#saved')).toContainText('34 parts')
  await page.screenshot({ path: info.outputPath('front.png') })
  await studio.orbit(320, 0)
  await studio.press('f')
  await page.screenshot({ path: info.outputPath('back.png') })

  const shapes = () => page.evaluate(() => [...(window as any).studio.library.keys()].filter((id: string) => id.startsWith('cable ')).sort())
  const built = await shapes()
  expect(built).toHaveLength(4)
  await page.locator('#plan').click()
  const rows = page.locator('#steps button')
  await expect(rows).not.toHaveCount(0)
  await rows.last().click()
  expect(await shapes()).toEqual(built)
  await page.screenshot({ path: info.outputPath('step.png') })
  expect(errors).toEqual([])
})
