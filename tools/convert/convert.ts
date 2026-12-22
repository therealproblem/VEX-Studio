// Usage: node tools/convert/convert.ts [list.json] [folder of STEP files] [output folder]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gridError } from '../../src/core/connectors.ts'
import { convertStep, type PartEntry } from './step.ts'

const [listFile = 'tools/convert/parts.json', stepFolder = 'CAD/VEXIQ', outFolder = 'vex-cad/parts'] = process.argv.slice(2)
const list: PartEntry[] = JSON.parse(readFileSync(listFile, 'utf8'))

mkdirSync(outFolder, { recursive: true })
const report = list.map((entry) => {
  const started = performance.now()
  const part = convertStep(entry, readFileSync(join(stepFolder, entry.file)))
  const json = JSON.stringify(part)
  writeFileSync(join(outFolder, `${entry.id}.json`), json)
  const count = (kind: string) => part.connectors.filter((c) => c.kind === kind).length || ''
  return {
    name: entry.name,
    'size (mm)': part.box[1].map((v, i) => (v - part.box[0][i]).toFixed(2)).join(' x '),
    holes: count('hole'),
    pins: count('pin'),
    sockets: count('socket'),
    shaft: count('shaft'),
    'off grid (mm)': gridError(part.connectors)?.toFixed(3) ?? '',
    triangles: part.indices.length / 3,
    KB: Math.round(json.length / 1024),
    ms: Math.round(performance.now() - started),
  }
})
writeFileSync(join(outFolder, 'index.json'), JSON.stringify(list.map(({ id }) => id)))
console.table(report)
