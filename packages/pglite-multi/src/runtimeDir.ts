import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as zlib from 'node:zlib'
import { untar, REGTYPE, DIRTYPE, LNKTYPE } from 'tinytar'

/**
 * The files Postgres needs besides the database (share/, lib/...) come in
 * an archive. Every process mounts them from disk, so the archive is
 * unpacked once, in a directory shared by all servers of this version.
 *
 * @param archive pglite-multi-fs.tar.gz
 * @param dir where to unpack; by default a directory under the temporary
 *            directory of the system, named after the archive
 * @returns the directory
 */
export async function prepareRuntimeDir(
  archive: URL,
  dir?: string,
): Promise<string> {
  const stat = await fs.promises.stat(archive)
  const target =
    dir ??
    path.join(
      os.tmpdir(),
      `pglite-multi-${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}`,
    )
  const marker = path.join(target, '.unpacked')
  if (fs.existsSync(marker)) return target

  // unpack next to the target and rename: another server starting at the
  // same time either wins or finds a complete directory
  const tmp = `${target}.${process.pid}.${Date.now().toString(36)}`
  await fs.promises.mkdir(tmp, { recursive: true })
  unpack(zlib.gunzipSync(await fs.promises.readFile(archive)), tmp)
  await fs.promises.writeFile(path.join(tmp, '.unpacked'), '')
  if (dir) {
    // asked for this very directory: fill it
    await fs.promises.cp(tmp, target, { recursive: true })
    await fs.promises.rm(tmp, { recursive: true, force: true })
    return target
  }
  try {
    await fs.promises.rename(tmp, target)
  } catch (e) {
    await fs.promises.rm(tmp, { recursive: true, force: true })
    if (!fs.existsSync(marker)) throw e
  }
  return target
}

/** Unpack a tar archive in a directory of the host */
export function unpack(tarball: Uint8Array, dir: string) {
  // the names are compared with it below
  dir = path.resolve(dir)
  const files = untar(tarball)
  for (const file of files) {
    const to = path.join(dir, file.name)
    if (!to.startsWith(dir)) continue
    if (file.type === DIRTYPE) {
      fs.mkdirSync(to, { recursive: true })
    } else if (file.type === REGTYPE || file.type === undefined) {
      fs.mkdirSync(path.dirname(to), { recursive: true })
      fs.writeFileSync(to, file.data ?? new Uint8Array(0), {
        mode: file.mode ? file.mode & 0o777 : 0o644,
      })
    }
  }
  // hard links (time zones that are aliases of another one): copies
  for (const file of files) {
    if (file.type !== LNKTYPE || !file.linkName) continue
    const to = path.join(dir, file.name)
    const from = path.join(dir, file.linkName)
    if (!to.startsWith(dir) || !from.startsWith(dir)) continue
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
  }
}
