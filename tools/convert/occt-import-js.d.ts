declare module 'occt-import-js' {
  interface OcctMesh {
    name: string
    color?: [number, number, number]
    brep_faces: { first: number; last: number; color: [number, number, number] | null }[]
    attributes: { position: { array: number[] }; normal?: { array: number[] } }
    index: { array: number[] }
  }
  interface Occt {
    ReadStepFile(
      content: Uint8Array,
      params: {
        linearUnit?: 'millimeter'
        linearDeflectionType?: 'bounding_box_ratio' | 'absolute_value'
        linearDeflection?: number
        angularDeflection?: number
      } | null,
    ): { success: boolean; meshes: OcctMesh[] }
  }
  export default function occtimportjs(): Promise<Occt>
}
