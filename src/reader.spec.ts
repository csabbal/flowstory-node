import { expect } from 'chai'
import { mkdtempSync, truncateSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import sinon from 'sinon'
import { gzipSync } from 'zlib'
import { traced } from './calls'
import { setConfig } from './config'
import { initId } from './context'
import { closeFlowStory, logger } from './logger'
import { getInitLog, getRequestLog, getRequestLogs, listRequests } from './reader'
import { startFlow } from './startFlow'
import { startLog } from './testHelpers'

/** A line of the log at a second of the day 2026-12-20 */
const line = (second: number, id: string, text: string, data?: object) => {
    const time = new Date(Date.UTC(2026, 11, 20, 10, 0, second)).toISOString()
    return `${time} info (${id}): ${text}${data ? ` | data=${JSON.stringify(data)}` : ''}\n`
}
const at = (second: number) => new Date(Date.UTC(2026, 11, 20, 10, 0, second)).toISOString()
const access = (init = 'init-1') => ({ v: 1, initId: init })
const http = (event: string, callId: string, callerId: string | null) => ({
    v: 1, event, app: 'a', requestId: 'r1', callId, callerId, component: 'HTTP', method: 'GET /a', seq: 1,
    ...event === 'starts' && { initId: 'init-1' }
})

describe('reader', () => {
    let logDir: string
    const write = (name: string, ...lines: string[]) => {
        const text = lines.join('')
        writeFileSync(join(logDir, name), name.endsWith('.gz') ? gzipSync(text) : text)
    }

    beforeEach(() => { logDir = mkdtempSync(join(tmpdir(), 'flowstory-')) })
    afterEach(async () => {
        sinon.restore()
        await closeFlowStory()
        setConfig(undefined)
    })

    const messages = async (id: string) => (await getRequestLog(id, { logDir })).map(entry => entry.message)

    describe('getRequestLogs', () => {
        it('should find many requests at once, and leave out old files', async () => {
            write('info-20261219.log', line(1, 'r1', 'old'))
            write('info-20261220.log', line(3, 'r2', 'b'), line(2, 'r1', 'a'), line(4, 'r3', 'c'))
            utimesSync(join(logDir, 'info-20261219.log'), new Date(at(0)), new Date(at(0)))
            const all = await getRequestLogs(['r1', 'r2', 'r9'], { logDir })
            expect([...all].map(([id, entries]) => [id, entries.map(({ message }) => message)]))
                .to.deep.equal([['r1', ['old', 'a']], ['r2', ['b']]])
            const recent = await getRequestLogs(['r1'], { logDir, since: new Date(at(1)) })
            expect(recent.get('r1')!.map(({ message }) => message)).to.deep.equal(['a'])
        })
    })

    describe('getRequestLog', () => {
        it('should find the entries of one ID in all files, in time order', async () => {
            write('info-20261220.log.1', line(5, 'r1', 'third'), line(6, 'r2', 'other'))
            write('info-20261220.log', line(3, 'r1', 'second'))
            write('info-20261219.log.gz', line(1, 'r1', 'first'))
            write('info-20261220.log.2.gz', line(7, 'r1', 'fourth'))
            write('notes.log', line(1, 'r1', 'not a log of the package'))
            expect(await messages('r1')).to.deep.equal(['first', 'second', 'third', 'fourth'])
            expect((await getRequestLog('r1', { logDir }))[0])
                .to.deep.equal({ ts: at(1), level: 'info', requestId: 'r1', message: 'first' })
        })

        it('should not read a file twice while it is being zipped', async () => {
            write('info-20261219.log', line(1, 'r1', 'x'))
            write('info-20261219.log.gz', line(1, 'r1', 'x'))
            expect(await messages('r1')).to.deep.equal(['x'])
        })

        it('should read the error log only when there is no other', async () => {
            write('error-20261220.log', line(1, 'r1', 'x'))
            expect(await messages('r1')).to.deep.equal(['x'])
            write('info-20261220.log', line(1, 'r1', 'x'))
            expect(await messages('r1')).to.deep.equal(['x'])
        })

        it('should add lines without a time to the entry before them', async () => {
            write('info-20261220.log', ' lost\n', line(1, 'r1', 'Error: no'), '    at a.ts:1\n', '\n',
                '    at b.ts:2\n', line(2, 'r2', 'other'), '    at c.ts:3\n')
            expect(await messages('r1')).to.deep.equal(['Error: no\n    at a.ts:1\n\n    at b.ts:2'])
        })

        it('should find the real data', async () => {
            write('info-20261220.log',
                line(1, 'r1', 'a | data={"v":1}', { v: 1, input: 'b | data={"v":1}' }),
                line(2, 'r1', 'c | data={"v":2}'))
            const [first, second] = await getRequestLog('r1', { logDir })
            expect(first).to.deep.include({ message: 'a | data={"v":1}', data: { v: 1, input: 'b | data={"v":1}' } })
            expect(second.message).to.equal('c | data={"v":2}')
            expect(second).to.not.have.property('data')
        })

        it('should ignore an incomplete last line', async () => {
            write('info-20261220.log', line(1, 'r1', 'x'), line(2, 'r1', 'half a li').trimEnd())
            expect(await messages('r1')).to.deep.equal(['x'])
        })

        it('should read colours, Windows line ends and characters of several bytes', async () => {
            const long = 'árvíztűrő'.repeat(20_000)
            write('info-20261220.log',
                `${at(1)} \x1b[32m\x1b[32minfo\x1b[32m\x1b[39m (r1): old\r\n`, line(2, 'r1', long))
            const entries = await getRequestLog('r1', { logDir })
            expect(entries.map(entry => entry.level)).to.deep.equal(['info', 'info'])
            expect(entries.map(entry => entry.message)).to.deep.equal(['old', long])
        })

        it('should give nothing for a missing folder', async () => {
            const options = { logDir: join(logDir, 'missing') }
            expect(await getRequestLog('r1', options)).to.deep.equal([])
            expect(await listRequests(options)).to.deep.equal([])
            expect(await getInitLog('r1', options)).to.deep.equal([])
        })

        it('should skip a damaged file with a warning', async () => {
            const warn = sinon.stub(logger, 'warn')
            writeFileSync(join(logDir, 'info-20261218.log.gz'), 'not zipped')
            write('info-20261219.log.gz', line(1, 'r1', 'x'.repeat(100)))
            truncateSync(join(logDir, 'info-20261219.log.gz'), 40)
            write('info-20261220.log', line(3, 'r1', 'y'))
            expect(await messages('r1')).to.deep.equal(['y'])
            expect(warn.args.join()).to.contain('info-20261218.log.gz').and.to.contain('info-20261219.log.gz')
        })
    })

    describe('listRequests', () => {
        const list = (since?: Date) => listRequests({ logDir, since })

        it('should give title, start, duration and status, newest first', async () => {
            write('info-20261220.log',
                line(1, 'r1', '--> POST /api/order?a=1', access()), line(1, 'r1', '--> POST body: {"a":1}'),
                line(1, 'r1', '[OrderService] [create] starts'), line(2, 'r1', '<-- POST /api/order?a=1 201 - 12ms'),
                line(3, 'r2', '--> GET /a', access()), line(3, 'r2', '<-- GET /a 404 - 1ms'),
                line(4, 'r3', '--> GET /b', access()), line(4, 'r3', '<-- GET /b aborted - 5ms'),
                line(5, 'r4', '--> GET /c', access()),
                line(6, 'r5', '--> KAFKA image.uploaded', access()),
                line(6, 'r5', '<-- KAFKA image.uploaded ok - 85ms'),
                line(7, 'r6', '--> JOB clean up', access()), line(7, 'r6', '<-- JOB clean up error - 3ms'),
                line(8, 'init-1', '[database] [shop] starts'), line(9, '-', 'plain'))
            expect(await list()).to.deep.equal([
                { requestId: 'r6', title: 'JOB clean up', startedAt: at(7), durationMs: 3, status: 'error' },
                { requestId: 'r5', title: 'KAFKA image.uploaded', startedAt: at(6), durationMs: 85, status: 'ok' },
                { requestId: 'r4', title: 'GET /c', startedAt: at(5), durationMs: null, status: 'unfinished' },
                { requestId: 'r3', title: 'GET /b', startedAt: at(4), durationMs: 5, status: 'error' },
                { requestId: 'r2', title: 'GET /a', startedAt: at(3), durationMs: 1, status: 'error' },
                { requestId: 'r1', title: 'POST /api/order', startedAt: at(1), durationMs: 12, status: 'ok' }
            ])
        })

        it('should filter by the start, and not read files that are older', async () => {
            write('info-20261219.log', line(9, 'r9', '--> GET /old-file', access()))
            utimesSync(join(logDir, 'info-20261219.log'), new Date(at(0)), new Date(at(0)))
            write('info-20261220.log', line(1, 'r1', '--> GET /a', access()), line(3, 'r2', '--> GET /b', access()),
                line(4, 'r1', '<-- GET /a 200 - 3000ms'))
            expect((await list(new Date(at(3)))).map(request => request.requestId)).to.deep.equal(['r2'])
        })

        it('should show the most recent request of an ID', async () => {
            write('info-20261220.log', line(1, 'r1', '--> GET /a', access()), line(1, 'r1', '<-- GET /a 500 - 1ms'),
                line(5, 'r1', '--> GET /b', access()), line(6, 'r1', '<-- GET /b 200 - 9ms'))
            expect(await list()).to.deep.equal(
                [{ requestId: 'r1', title: 'GET /b', startedAt: at(5), durationMs: 9, status: 'ok' }])
        })

        it('should give each of two overlapping requests its own end', async () => {
            write('info-20261220.log',
                line(1, 'r1', '--> GET /a', http('starts', 'c1', null)),
                line(2, 'r1', '--> GET /a', http('starts', 'c2', 'c1')),
                line(3, 'r1', '<-- GET /a 404 - 1ms', http('failed', 'c2', 'c1')),
                line(4, 'r1', '<-- GET /a 200 - 3ms', http('finished', 'c1', null)))
            expect(await list()).to.deep.equal(
                [{ requestId: 'r1', title: 'GET /a', startedAt: at(1), durationMs: 3, status: 'ok', callerId: null }])
        })

        it('should give the caller with the flow on, and prefer the request from outside', async () => {
            write('info-20261220.log', line(1, 'r2', '--> GET /a', { ...http('starts', 'c5', 'c4'), requestId: 'r2' }),
                line(1, 'r1', '--> GET /a', http('starts', 'c1', null)),
                line(2, 'r1', '--> GET /b', http('starts', 'c2', 'x1')))
            const found = await list()
            expect(found.map(({ requestId, title, callerId }) => [requestId, title, callerId]))
                .to.deep.equal([['r1', 'GET /a', null], ['r2', 'GET /a', 'c4']])
        })

        it('should give the same with the flow on and off', async () => {
            const results = []
            for (const flow of [true, false]) {
                const dir = startLog({ flow })
                const headers = { 'FlowStory-Request-Id': 'r1' }
                startFlow({ type: 'job', name: 'clean', headers }, () => traced('A.b', () => 1)())
                await closeFlowStory()
                const [{ callerId, startedAt, ...request }] = await listRequests({ logDir: dir })
                expect(startedAt).to.be.a('string')
                expect(callerId).to.equal(flow ? null : undefined)
                results.push(request)
            }
            expect(results[0]).to.deep.include({ requestId: 'r1', title: 'JOB clean', status: 'ok' })
            expect({ ...results[0], durationMs: 0 }).to.deep.equal({ ...results[1], durationMs: 0 })
        })
    })

    describe('getInitLog', () => {
        const init = async (id: string) => (await getInitLog(id, { logDir })).map(entry => entry.message)

        it('should give the init lines of the start that handled the request', async () => {
            write('info-20261219.log.gz', line(1, 'init-1', '[app] [a] starts', { v: 1, app: 'a' }),
                line(1, 'init-1', '[database] [x] starts'), line(2, 'r1', '--> GET /a', access('init-1')),
                line(2, 'both', '--> GET /a', access('init-1')))
            write('info-20261220.log', line(3, 'r3', '--> GET /a', http('starts', 'c1', null)),
                line(4, 'init-2', '[app] [a] starts', { v: 1, app: 'a' }),
                line(5, 'r2', '--> GET /a', access('init-2')), line(6, 'both', '--> GET /a', access('init-2')),
                line(7, 'r4', '--> GET /a', access('init-3')))
            expect(await init('r1')).to.deep.equal(['[app] [a] starts', '[database] [x] starts'])
            expect(await init('r3')).to.have.length(2)
            expect(await init('r2')).to.deep.equal(['[app] [a] starts'])
            expect(await init('both')).to.deep.equal(['[app] [a] starts'])
            expect(await init('r4')).to.deep.equal([])
            expect(await init('unknown')).to.deep.equal([])
        })

        it('should read the folder of the settings', async () => {
            startLog({ description: 'Shop' })
            startFlow({ type: 'job', name: 'a', headers: { 'FlowStory-Request-Id': 'r1' } }, () => { })
            await closeFlowStory()
            const [app] = await getInitLog('r1')
            expect(app).to.deep.include({
                requestId: initId, message: '[app] [shop-api] starts - Shop',
                data: { v: 1, app: 'shop-api', description: 'Shop' }
            })
        })
    })
})
