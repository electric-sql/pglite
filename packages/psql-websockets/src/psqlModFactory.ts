import PsqlModFactory from '../release/psql'

type WasmImport = (...args: number[]) => unknown

type TtyStream = {
  tty?: { ops: { ioctl_tiocgwinsz: () => [number, number] } }
}

export interface PsqlMod {
  ENV: Record<string, string>
  FS: typeof FS & { streams: TtyStream[] }
  Asyncify: {
    handleAsync: (startAsync: () => Promise<unknown>) => unknown
  }
  callMain: (args: string[]) => number
  _pgl_set_use_native_sockets: (newValue: number) => number
}

export interface PsqlModOptions {
  thisProgram: string
  wasmMemory: WebAssembly.Memory
  /** Where emscripten's socket emulation connects to */
  websocket: { url: string; subprotocol: string | null }
  preRun: Array<(mod: PsqlMod) => void>
  /** Returns the next byte, undefined if there is none yet, null on EOF */
  stdin: () => number | null | undefined
  stdout: (byte: number | null) => void
  stderr: (byte: number | null) => void
  onExit: (status: number) => void
  onAbort: (reason: unknown) => void
  instantiateWasm: (
    imports: Record<string, Record<string, WasmImport>>,
    receiveInstance: (
      instance: WebAssembly.Instance,
      module: WebAssembly.Module,
    ) => void,
  ) => Record<string, never>
}

export default PsqlModFactory as unknown as (
  options: PsqlModOptions,
) => Promise<PsqlMod>
