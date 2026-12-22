// Usage: node tools/convert/convert.ts [list.json] [folder of STEP files] [output folder]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gridError } from '../../src/core/holes.ts'
import { convertStep } from './step.ts'

const [listFile = 'tools/convert/parts.json', stepFolder = 'CAD/VEXIQ', outFolder = 'vex-cad/parts'] = process.argv.slice(2)
const list: { id: string; name: string; file: string }[] = JSON.parse(readFileSync(listFile, 'utf8'))

mkdirSync(outFolder, { recursive: true })
const report = list.map(({ id, name, file }) => {
  const started = performance.now()
  const part = convertStep(id, name, readFileSync(join(stepFolder, file)))
  const json = JSON.stringify(part)
  writeFileSync(join(outFolder, `${id}.json`), json)
  return {
    name,
    'size (mm)': part.size.map((v) => v.toFixed(2)).join(' x '),
    holes: part.holes.length,
    'hole diameters': [...new Set(part.holes.map((h) => (h.radius * 2).toFixed(2)))].join(', '),
    'off grid (mm)': gridError(part.holes)?.toFixed(3) ?? '-',
    triangles: part.indices.length / 3,
    KB: Math.round(json.length / 1024),
    ms: Math.round(performance.now() - started),
  }
})
writeFileSync(join(outFolder, 'index.json'), JSON.stringify(list.map(({ id }) => id)))
console.table(report)
