/**
 * A browser gives the thread of a worker a call stack of about 1 MB. It does
 * not let us choose the size, and does not say how much is left; overflowing
 * it is a crash of the process. So try it out: call functions that need a
 * known part of the stack, and see whether that fails.
 *
 * They are WebAssembly functions with many parameters, as those are passed on
 * the stack. (The arguments of a JavaScript function may be on the heap.)
 */
const PARAMETERS = 1000 // the most an engine accepts
const FRAME_SIZE = PARAMETERS * 8
const ROOM = 128 * 1024

/**
 * (func $f (param i64 i64 ... i32)
 *   (if (local.get <last>)
 *     (then (call $f (local.get 0) ... (i32.sub (local.get <last>)
 *                                               (i32.const 1))))))
 * (func (export "try") (param i32)
 *   (call $f (i64.const 0) (i64.const 0) ... (local.get 0)))
 */
function moduleBytes(): Uint8Array {
  const leb = (n: number): number[] =>
    n < 0x80 ? [n] : [(n & 0x7f) | 0x80, ...leb(n >>> 7)]
  const sized = (bytes: number[]) => [...leb(bytes.length), ...bytes]
  const [I32, I64, VOID, END] = [0x7f, 0x7e, 0x40, 0x0b]
  const get = (local: number) => [0x20, ...leb(local)]
  const call = [0x10, 0]
  const last = PARAMETERS - 1
  const wide = Array.from({ length: last }, (_, i) => i)
  const f = [
    ...[0, ...get(last), 0x04, VOID],
    ...wide.flatMap(get),
    ...[...get(last), 0x41, 1, 0x6b, ...call, END, END],
  ]
  const entry = [0, ...wide.flatMap(() => [0x42, 0]), ...get(0), ...call, END]
  return new Uint8Array([
    ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    // the types, the functions, the export and the code
    ...[
      1,
      ...sized([
        ...[2, 0x60, ...leb(PARAMETERS), ...wide.map(() => I64), I32, 0],
        ...[0x60, 1, I32, 0],
      ]),
    ],
    ...[3, ...sized([2, 0, 1])],
    ...[7, ...sized([1, 3, 0x74, 0x72, 0x79, 0, 1])],
    ...[10, ...sized([2, ...sized(f), ...sized(entry)])],
  ])
}

/** @returns a function that tells whether less than 128 kB are left */
export function createCallStackCheck(): () => boolean {
  const module = new WebAssembly.Module(moduleBytes())
  const { exports } = new WebAssembly.Instance(module)
  const tryCalls = exports.try as (depth: number) => void
  const depth = Math.ceil(ROOM / FRAME_SIZE)
  return () => {
    try {
      tryCalls(depth)
      return false
    } catch {
      return true
    }
  }
}
