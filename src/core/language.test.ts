import { existsSync, readFileSync } from 'node:fs'
import { afterEach, expect, test } from 'vitest'
import { GROUP_NAMES } from '../../tools/convert/groups.ts'
import { CHINESE } from './chinese.ts'
import { isWords, partName, searchWords, setLanguage, t } from './language.ts'
import type { PartListing } from './part.ts'

afterEach(() => void setLanguage('en'))

test('texts and part names follow the language', () => {
  const beam = { id: '228-2500-003', name: '1x4 Beam' }
  expect([t('Step {0}', 4), partName(beam)]).toEqual(['Step 4', '1x4 Beam'])
  setLanguage('zh-CN')
  expect([t('Step {0}', 4), partName(beam)]).toEqual(['步骤 4', '1x4 结构梁'])
  expect(partName({ id: 'new', name: 'New part' })).toBe('New part')
  for (const typed of ['1x4 beam', '1x4结构梁']) expect(searchWords(beam)).toContain(typed)
})

test('every value has its place in the Chinese text too', () => {
  const places = (text: string) => (text.match(/\{\d\}/g) ?? []).sort()
  for (const [english, chinese] of Object.entries(CHINESE)) expect(places(chinese), english).toEqual(places(english))
})

test('every group of parts has a Chinese name', () => expect(GROUP_NAMES.filter((name) => !isWords(name))).toEqual([]))

const index = 'vex-cad/parts/index.json'
test.skipIf(!existsSync(index))('every part has its own Chinese name', () => {
  setLanguage('zh-CN')
  const parts: PartListing[] = JSON.parse(readFileSync(index, 'utf8'))
  expect(parts.filter((p) => partName(p) === p.name)).toEqual([])
  expect(new Set(parts.map(partName)).size).toBe(parts.length)
})
