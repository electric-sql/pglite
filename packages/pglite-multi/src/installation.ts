/**
 * The files Postgres needs besides the database (share/, lib/...): the
 * installation. They come in an archive and are unpacked into a volume in
 * shared memory, once, before the postmaster starts. Every process mounts
 * that volume, so all of them see the same files, on Node.js and in
 * browsers alike. The files of the extensions are added to it: see
 * extensions.ts.
 */
import { untar, DIRTYPE, LNKTYPE, REGTYPE } from 'tinytar'
import { forSharedMemory, type ExtensionBundle } from './extensions.js'
import { VolumeFiles, type Files, type Platform } from './platform.js'
import { SharedVolume } from './shared-memfs/volume.js'

// file types in the mode of a file (st_mode)
const S_IFDIR = 0o040000
const S_IFREG = 0o100000

/** An archive as it was loaded, unzipped if it is not already */
async function unzipped(data: Uint8Array): Promise<Uint8Array> {
  // (a server may send a .gz file as compressed content: then it is not)
  if (data[0] !== 0x1f || data[1] !== 0x8b) return data
  return new Uint8Array(
    await new Response(
      new Blob([data as BlobPart])
        .stream()
        .pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer(),
  )
}

/**
 * Unpack a tar archive in a volume
 * @param convert what a file is written as, given its name and content
 */
function unpack(
  tarball: Uint8Array,
  volume: SharedVolume,
  convert: (name: string, data: Uint8Array) => Uint8Array = (_, data) => data,
) {
  const split = (path: string) => {
    const names = path.split('/').filter((name) => name && name !== '.')
    return { dirs: names.slice(0, -1), name: names.at(-1) }
  }
  const directory = (names: string[]) => {
    let dir = volume.root
    for (const name of names) {
      dir =
        volume.lookup(dir, name) ?? volume.create(dir, name, S_IFDIR | 0o755)
    }
    return dir
  }
  const files = untar(tarball)
  for (const file of files) {
    const { dirs, name } = split(file.name)
    if (!name) continue
    if (file.type === DIRTYPE) {
      directory([...dirs, name])
    } else if (file.type === REGTYPE || file.type === undefined) {
      const mode = S_IFREG | ((file.mode ?? 0o644) & 0o777)
      const dir = directory(dirs)
      // (an extension may bring a newer version of a file)
      if (volume.lookup(dir, name)) volume.remove(dir, name, false)
      const created = volume.create(dir, name, mode)
      const data = convert(file.name, file.data ?? new Uint8Array(0))
      volume.write(created, data, 0, data.length, 0)
    }
  }
  // hard links (time zones that are aliases of another one): copies
  for (const file of files) {
    if (file.type !== LNKTYPE || !file.linkName) continue
    const { dirs, name } = split(file.name)
    const data = volume.readFile(file.linkName)
    if (!name || !data) continue
    const copy = volume.create(directory(dirs), name, S_IFREG | 0o644)
    volume.write(copy, data, 0, data.length, 0)
  }
}

/** The installation, with the files of these extensions */
export async function loadInstallation(
  platform: Platform,
  extensions: ExtensionBundle[] = [],
): Promise<Files> {
  const [archive, ...bundles] = await Promise.all([
    platform.loadInstallationArchive().then(unzipped),
    ...extensions.map(({ name, url }) =>
      platform.loadFile(url, `the extension "${name}"`).then(unzipped),
    ),
  ])
  const volume = new SharedVolume({ lockTimeout: 1000 })
  unpack(archive, volume)
  for (const bundle of bundles) unpack(bundle, volume, forSharedMemory)
  return new VolumeFiles(volume)
}
