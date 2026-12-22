// (what this package uses of tinytar, which has no types of its own)
declare module 'tinytar' {
  interface TarFile {
    name: string
    mode?: number
    type?: number
    linkName?: string
    data: Uint8Array
  }

  function untar(buffer: Uint8Array): TarFile[]

  // Values used in typeflag field
  const REGTYPE: number
  const LNKTYPE: number
  const DIRTYPE: number
}
