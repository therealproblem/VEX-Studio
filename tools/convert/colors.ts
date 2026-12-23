const BLUE = '#0077c8'
const ORANGE = '#ff671f'
const GREEN = '#97d700'
const LIGHT_GREY = '#d9d9d6'
const SILVER = '#c6c6c6'
const GREY = '#a7a8a9'
const DARK_GREY = '#898d8d'
const CHARCOAL = '#54585a'
const BLACK = '#25282a'

/**
 * The colours VEX draws the 2nd gen kit in (vexrobotics.com/parts/228-7755), in the shades its CAD uses.
 * The first match wins. Parts that aren't in the kit take the colour of their family.
 */
const KIT: [RegExp, string][] = [
  [/30 Degree.* Beam/, ORANGE],
  [/60 Degree.* Beam/, GREEN],
  [/(45 Degree|Angle|Tee|Lock).* Beam/, BLUE],
  [/^2x\d+ Beam/, DARK_GREY],
  [/Beam/, GREY],
  [/Plate/, CHARCOAL],
  [/1x1 Connector Pin/, BLUE],
  [/1x1 Idler Pin/, ORANGE],
  [/0x2 Idler Pin/, GREEN],
  [/1x2 Connector Pin/, GREY],
  [/0x2 Connector Pin/, DARK_GREY],
  [/(2x2|0x3) Connector Pin/, CHARCOAL],
  [/Standoff Connector/, BLUE],
  [/0\.25x Pitch Standoff/, LIGHT_GREY],
  [/Standoff/, BLACK],
  [/Corner Connector/, LIGHT_GREY],
  [/Motor Snap Shaft|2x Pitch Plastic Motor Shaft/, ORANGE],
  [/4x Pitch Plastic Motor Shaft/, GREEN],
  [/3x Pitch Capped Plastic Shaft/, DARK_GREY],
  [/Plastic Shaft/, CHARCOAL],
  [/Pitch (Capped )?Shaft/, SILVER],
  [/Rubber Shaft Collar|Spacer/, BLACK],
  [/^Washer/, DARK_GREY],
  [/Tire/, BLACK],
  [/Hub/, LIGHT_GREY],
  [/Panel/, LIGHT_GREY],
  [/Gear/, BLUE],
  [/Sprocket/, ORANGE],
  [/Rubber Band Anchor|Spool/, BLUE],
  [/Rubber Band/, ORANGE],
  [/Rope|Chain Link|Traction Link|Cable Anchor|Intake Flap/, BLACK],
  [/^Air Tank/, DARK_GREY],
  [/Pneumatic/, CHARCOAL],
]

export const kitColor = (name: string) => KIT.find(([words]) => words.test(name))?.[1]
