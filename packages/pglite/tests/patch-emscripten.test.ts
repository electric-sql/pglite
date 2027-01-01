import { describe, expect, it } from 'vitest'
import { unrefEmscriptenSetitimer } from '../scripts/patch-emscripten'

describe('unrefEmscriptenSetitimer', () => {
  it('unrefs the timer handle in unminified Emscripten output', () => {
    const input =
      'var __setitimer_js=(which,timeout_ms)=>{if(timers[which]){clearTimeout(timers[which].id);delete timers[which]}if(!timeout_ms)return 0;var id=setTimeout(()=>{delete timers[which];callUserCallback(__emscripten_timeout,which,_emscripten_get_now())},timeout_ms);timers[which]={id,timeout_ms};return 0};__setitimer_js.sig="iid";'
    const output = unrefEmscriptenSetitimer(input)
    expect(output).toContain('(id?.unref?.(),timers[which]={id,timeout_ms});return 0')
    expect(unrefEmscriptenSetitimer(output)).toBe(output)
  })

  it('unrefs the timer handle in minified return-expression output', () => {
    const input =
      'var __setitimer_js=(e,r)=>{if(timers[e]&&(clearTimeout(timers[e].id),delete timers[e]),!r)return 0;var t=setTimeout(()=>{delete timers[e],callUserCallback(__emscripten_timeout,e,_emscripten_get_now())},r);return timers[e]={id:t,timeout_ms:r},0};__setitimer_js.sig="iid";'
    const output = unrefEmscriptenSetitimer(input)
    expect(output).toContain('return (t?.unref?.(),timers[e]={id:t,timeout_ms:r}),0')
    expect(unrefEmscriptenSetitimer(output)).toBe(output)
  })

  it('patches every __setitimer_js when multiple modules are inlined', () => {
    const first =
      'var __setitimer_js=(e,t)=>{var r=setTimeout(()=>{},t);return timers[e]={id:r,timeout_ms:t},0};__setitimer_js.sig="iid";'
    const second =
      'var __setitimer_js=(which,timeout_ms)=>{var id=setTimeout(()=>{},timeout_ms);timers[which]={id,timeout_ms};return 0};__setitimer_js.sig="iid";'
    const output = unrefEmscriptenSetitimer(`${first}/*sep*/${second}`)
    expect(output).toContain('return (r?.unref?.(),timers[e]={id:r,timeout_ms:t}),0')
    expect(output).toContain('(id?.unref?.(),timers[which]={id,timeout_ms});return 0')
    expect(unrefEmscriptenSetitimer(output)).toBe(output)
  })

  it('returns input unchanged when __setitimer_js is absent', () => {
    const input = 'export const foo = 1'
    expect(unrefEmscriptenSetitimer(input)).toBe(input)
  })
})
