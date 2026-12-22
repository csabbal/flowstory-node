/** How a function ended: with a value or with an error */
export type End = { value: unknown } | { error: unknown }

/**
 * Runs a function and tells how it ended, without changing anything for its caller: the same value, the
 * same promise, the same error. An object that only has a "then", such as a database query, is not run.
 * @param {Function} fn
 * @param {Function} onEnd must not throw
 */
export function observe<T>(fn: () => T, onEnd: (end: End) => void): T {
    let result: T
    try {
        result = fn()
    } catch (error) {
        onEnd({ error })
        throw error
    }
    if (result instanceof Promise) observePromise(result, onEnd)
    else onEnd({ value: result })
    return result
}

/**
 * Listening to a promise makes Node believe that its error is handled. So this finds out whether anybody
 * else listens, and if not, the error is reported as unhandled, as it would be without the package.
 */
function observePromise(promise: Promise<unknown>, onEnd: (end: End) => void): void {
    let isHandled = () => true
    promise.then(value => onEnd({ value }), error => {
        onEnd({ error })
        // after this tick everybody who is going to listen in time does so, as Node itself assumes
        process.nextTick(() => { if (!isHandled()) void Promise.reject(error) })
    })
    isHandled = watchListeners(promise)
}

/** Everything that listens to a promise (await, then, catch, Promise.all) first reads its constructor */
function watchListeners(promise: Promise<unknown>): () => boolean {
    const { constructor } = promise
    let isRead = false
    try {
        Object.defineProperty(promise, 'constructor', {
            configurable: true,
            get: () => {
                isRead = true
                return constructor
            }
        })
    } catch {
        return () => true
    }
    return () => isRead
}
