/**
 * Lightweight zero-dependency async mutex with synchronous uncontended fast-path.
 * API-compatible with async-mutex's Mutex for public exports.
 */
export class Mutex {
  _l = false
  private _q: Array<() => void> | null = null

  isLocked(): boolean {
    return this._l
  }

  private _rel(): void {
    const q = this._q
    if (q && q.length > 0) q.shift()!()
    else this._l = false
  }

  private _once(): () => void {
    let done = false
    return () => {
      if (!done) {
        done = true
        this._rel()
      }
    }
  }

  acquire(): Promise<() => void> {
    if (!this._l) {
      this._l = true
      return Promise.resolve(this._once())
    }
    return new Promise((resolve) => {
      ;(this._q ??= []).push(() => resolve(this._once()))
    })
  }

  runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = (resolve: (v: T) => void, reject: (e: any) => void): void => {
      try {
        const res = fn()
        if (res && typeof (res as any).then === 'function') {
          ;(res as Promise<T>).then(
            (v) => {
              this._rel()
              resolve(v)
            },
            (e) => {
              this._rel()
              reject(e)
            },
          )
        } else {
          this._rel()
          resolve(res as T)
        }
      } catch (e) {
        this._rel()
        reject(e)
      }
    }
    if (!this._l) {
      this._l = true
      try {
        const res = fn()
        if (res && typeof (res as any).then === 'function') {
          return (res as Promise<T>).finally(() => this._rel())
        }
        this._rel()
        return Promise.resolve(res)
      } catch (e) {
        this._rel()
        return Promise.reject(e)
      }
    }
    return new Promise<T>((resolve, reject) => {
      ;(this._q ??= []).push(() => run(resolve, reject))
    })
  }

  /** @internal Synchronous lock for zero-microtask fast-path when uncontended */
  _tryLockSync(): boolean {
    if (this._l) return false
    this._l = true
    return true
  }

  /** @internal Synchronous unlock matching _tryLockSync */
  _unlockSync(): void {
    this._rel()
  }
}
