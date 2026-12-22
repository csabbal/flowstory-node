import { expect } from 'chai'
import { observe } from './observe'

/** Collects the unhandled rejections during a test, instead of letting mocha fail on them */
async function unhandledDuring(run: () => void): Promise<unknown[]> {
    const seen: unknown[] = []
    const listeners = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', error => seen.push(error))
    try {
        run()
        await new Promise(resolve => setTimeout(resolve, 20))
    } finally {
        process.removeAllListeners('unhandledRejection')
        listeners.forEach(listener => process.on('unhandledRejection', listener))
    }
    return seen
}

describe('observe', () => {
    const error = new Error('no')
    const rejecting = () => observe(async () => { throw error }, () => { })

    it('should tell the result and the error of a synchronous function', () => {
        const ends: unknown[] = []
        expect(observe(() => 5, end => ends.push(end))).to.equal(5)
        expect(() => observe(() => { throw error }, end => ends.push(end))).to.throw(error)
        expect(ends).to.deep.equal([{ value: 5 }, { error }])
    })

    it('should return the original promise', async () => {
        const promise = Promise.resolve(5)
        const ends: unknown[] = []
        expect(observe(() => promise, end => ends.push(end))).to.equal(promise)
        expect(ends).to.deep.equal([])
        expect(await promise).to.equal(5)
        expect(ends).to.deep.equal([{ value: 5 }])
    })

    it('should report a rejection nobody handles, exactly once', async () => {
        expect(await unhandledDuring(() => { rejecting() })).to.deep.equal([error])
    })

    it('should not report a rejection somebody handles in any way', async () => {
        const seen = await unhandledDuring(() => {
            const ignore = () => { }
            rejecting().catch(ignore)
            rejecting().then(ignore, ignore)
            void (async () => { try { await rejecting() } catch { ignore() } })()
            void (async () => rejecting())().catch(ignore)
            Promise.all([rejecting(), rejecting()]).catch(ignore)
            new Promise(resolve => resolve(rejecting())).catch(ignore)
            void (async () => {
                const promise = rejecting()
                await Promise.resolve().then(ignore).then(ignore).then(ignore)
                await promise.catch(ignore)
            })()
        })
        expect(seen).to.deep.equal([])
    })

    it('should not run a thenable', () => {
        let calls = 0
        const query = { then: () => { calls++ } }
        const ends: unknown[] = []
        expect(observe(() => query, end => ends.push(end))).to.equal(query)
        expect(calls).to.equal(0)
        expect(ends).to.have.length(1)
    })
})
