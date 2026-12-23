/** Palette groups in the order they are shown. A part goes in the first one that matches its name. */
const GROUPS: [string, RegExp][] = [
  ['Beams', /Beam/],
  ['Plates', /Plate/],
  ['Pins', /(Connector|Idler|Sheet) Pin/],
  ['Standoffs', /Standoff/],
  ['Corner connectors', /Connector/],
  ['Shafts, collars and spacers', /Shaft|Collar|Spacer|Washer/],
  ['Wheels and tires', /Wheel|Tire|Hub/],
  ['Motors, sensors and brain', /Smart|Sensor|Switch|Touch LED|Radio|Controller|Robot (Brain|Battery)/],
  ['Pneumatics', /Pneumatic|Air Tank/],
  ['Gears and motion', /Gear(?! Panel)|Ratchet|Pawl|Cam\b|Linear|Turntable/],
  ['Chain, pulleys and belts', /Sprocket|Chain|Tread|Traction|Track|Pulley|Belt|Rope|Rubber Band|Spool|Cable/],
  ['Panels and body', /Panel|Sheet|Shuttle|Vehicle|Wind|Half Tube|Shell/],
]
const OTHER = 'Everything else'
export const GROUP_NAMES = [...GROUPS.map(([group]) => group), OTHER]

export const groupOf = (name: string) => GROUPS.find(([, words]) => words.test(name))?.[0] ?? OTHER

/** Sorts names the way people count: 1x2 before 1x12, and 0.25x before 0.5x. */
export const sortKey = (name: string) => name.replace(/\d*\.?\d+/g, (n) => Number(n).toFixed(3).padStart(9, '0'))
