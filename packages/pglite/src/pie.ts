/**
 * Placing the position independent server (pglite.wasm) in its memory.
 *
 * The server is linked position independent (-Wl,-pie in
 * postgres-pglite/build-pglite.sh), as the one of multi-process PGlite is:
 * where its static data, its stack and its heap go is not fixed in the
 * module, the frontend says. There is one instance here and the memory is
 * all its own: it goes at the bottom, with the stack and then the heap
 * above it, and the heap grows with the memory as far as that can grow.
 *
 * (packages/pglite-multi/src/process.ts does the same for every process of
 * multi-process PGlite, each at its own place in a memory they share.)
 */

/** Size of the stack (a multiple of 16; -sSTACK_SIZE in build-pglite.sh) */
const STACK_SIZE = 8 * 1024 * 1024

const align16 = (n: number) => Math.ceil(n / 16) * 16

function i32Global(value: number, mutable: boolean): WebAssembly.Global {
  return new WebAssembly.Global({ value: 'i32', mutable }, value)
}

/** Where the parts of the server are in its memory */
export interface PieLayout {
  /** its static data, followed by the stack and the heap */
  memoryBase: number
  stackLow: number
  stackHigh: number
  heapBase: number
  tableSize: number
}

/** Whether the module says itself where it goes, or is told */
export function isPositionIndependent(module: WebAssembly.Module): boolean {
  return WebAssembly.Module.imports(module).some(
    (i) => i.module === 'env' && i.name === '__memory_base',
  )
}

/**
 * How much static data the module has and how many functions go in its
 * table: the start of its `dylink.0` section
 * (https://github.com/WebAssembly/tool-conventions/blob/main/DynamicLinking.md).
 */
function dylinkInfo(module: WebAssembly.Module): {
  memorySize: number
  memoryAlign: number
  tableSize: number
} {
  const bytes = new Uint8Array(
    WebAssembly.Module.customSections(module, 'dylink.0')[0],
  )
  let pos = 0
  const uleb = () => {
    let result = 0
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[pos++]
      result |= (byte & 0x7f) << shift
      if (!(byte & 0x80)) return result >>> 0
    }
  }
  // subsections: type, size, content. WASM_DYLINK_MEM_INFO is 1.
  while (pos < bytes.length) {
    const type = uleb()
    const size = uleb()
    if (type === 1) {
      const memorySize = uleb()
      const memoryAlign = 2 ** uleb()
      return { memorySize, memoryAlign, tableSize: uleb() }
    }
    pos += size
  }
  throw new Error('pglite.wasm is not position independent')
}

/** The server at the bottom of its memory */
export function pieLayout(module: WebAssembly.Module): PieLayout {
  const info = dylinkInfo(module)
  // the first 1 kB stays unused, as in any Emscripten program
  const memoryBase = Math.ceil(1024 / info.memoryAlign) * info.memoryAlign
  const stackLow = align16(memoryBase + info.memorySize)
  const stackHigh = stackLow + STACK_SIZE
  return {
    memoryBase,
    stackLow,
    stackHigh,
    // nothing above the heap: it can have all the memory there will be
    heapBase: stackHigh,
    tableSize: info.tableSize,
  }
}

/**
 * The imports that put the module there: its static data goes where the
 * `__memory_base` import says, its stack where `__stack_pointer` points and
 * its functions in the table it is given. The glue only has placeholders
 * for these (postgres-pglite/pglite/src/js/library-multi.js).
 */
export function placeImports(
  imports: any,
  table: WebAssembly.Table,
  layout: PieLayout,
): WebAssembly.Imports {
  // The stack pointer and the table are changed in place and not replaced:
  // the glue hands the same objects to every extension it loads later.
  imports.env.__stack_pointer.value = layout.stackHigh
  table.grow(layout.tableSize)
  imports.env.__indirect_function_table = table
  const got = imports['GOT.mem']
  got.__heap_base.value = layout.heapBase
  got.__stack_low.value = layout.stackLow
  got.__stack_high.value = layout.stackHigh
  return {
    ...imports,
    env: {
      ...imports.env,
      __memory_base: i32Global(layout.memoryBase, false),
    },
  }
}

/**
 * What the glue sees of the instance: the data symbols exported by the
 * module are relative to its memory base, and the glue takes them for
 * addresses. Make them addresses.
 */
export function adaptExports(
  instance: WebAssembly.Instance,
  memoryBase: number,
): WebAssembly.Instance {
  const exports: Record<string, any> = {}
  for (const [name, value] of Object.entries(instance.exports)) {
    exports[name] =
      value instanceof WebAssembly.Global
        ? i32Global(value.value + memoryBase, false)
        : value
  }
  return { exports } as WebAssembly.Instance
}
