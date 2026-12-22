import { expect } from 'chai'
import sinon from 'sinon'
import { info, loggedMethod, traced } from './calls'
import { component } from './component'
import { setConfig } from './config'
import { storage } from './context'
import * as describeModule from './describe'
import { closeFlowStory } from './logger'
import { dataOf, readEvents, readLines, startLog, textOf } from './testHelpers'
import { FlowLayer } from './types'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const inRequest = <T>(fn: () => T) => storage.run({ requestId: 'r1', callId: null }, fn)
const texts = async (logDir: string) => (await readLines(logDir)).map(line => textOf(line).replace(/\d+ms/, 'Nms'))

@component({ name: 'TagService', capability: 'tagging', description: 'Manages tags' })
class TagService {
    factor = 2

    @loggedMethod('lists all tags')
    list(value?: unknown): unknown { info('cache was empty'); return value }

    @loggedMethod()
    fail(error: unknown) { throw error }

    @loggedMethod('[Ignored] double')
    double(n: number) { return n * this.factor }

    @loggedMethod('changes its input')
    change(input: { a: number }) { input.a = 2; return input }

    @loggedMethod('works statically')
    static make() { return 1 }
}

class OldService {
    @loggedMethod('[OldService] list')
    list() { return 1 }
}

class NamelessService {
    @loggedMethod('has only its class name')
    run() { return 1 }
}

describe('calls', () => {
    afterEach(async () => {
        sinon.restore()
        await closeFlowStory()
        setConfig(undefined)
    })

    describe('readable text', () => {
        it('should have one line per call with the flow off', async () => {
            const logDir = startLog()
            inRequest(() => {
                new TagService().double(2)
                new OldService().list()
                new NamelessService().run()
                TagService.make()
                traced('OrderService.create', () => 1)()
                traced('cleanup', () => 1)()
            })
            const lines = await readLines(logDir)
            expect(lines.map(textOf)).to.deep.equal([
                '[TagService] [double] starts',
                '[OldService] [list] starts',
                '[NamelessService] [run] starts - has only its class name',
                '[TagService] [make] starts - works statically',
                '[OrderService] [create] starts',
                '[shop-api] [cleanup] starts'
            ])
            expect(lines.every(line => line.includes('(r1)') && dataOf(line) === undefined)).to.equal(true)
        })

        it('should have the exact words of start, note, end and failure with the flow on', async () => {
            const logDir = startLog({ flow: true })
            const service = new TagService()
            service.list()
            expect(() => service.fail(new Error('no'))).to.throw('no')
            expect(await texts(logDir)).to.deep.equal([
                '[TagService] [list] starts - lists all tags',
                '[TagService] [list] note - cache was empty',
                '[TagService] [list] finished - Nms',
                '[TagService] [fail] starts',
                '[TagService] [fail] failed - Nms'
            ])
        })

        it('should have the arguments at level debug', async () => {
            const logDir = startLog({ level: 'debug' })
            new TagService().double(3)
            const lines = (await readLines(logDir, 'debug-')).map(textOf)
            expect(lines).to.deep.equal(['[TagService] [double] starts', '[TagService] [double] is called with [3]'])
        })
    })

    describe('events', () => {
        it('should have input, output and duration', async () => {
            const logDir = startLog({ flow: true })
            inRequest(() => new TagService().list({ password: 'x', a: 1 }))
            const [starts, note, finished] = await readEvents(logDir)
            expect(starts).to.deep.include({
                event: 'starts', requestId: 'r1', callerId: null, component: 'TagService', method: 'list',
                componentType: 'service', layer: 'domain', input: [{ password: '[REDACTED]', a: 1 }],
                description: 'lists all tags', capability: 'tagging', componentDescription: 'Manages tags'
            })
            expect(note).to.include({ event: 'note', callId: starts.callId, message: 'cache was empty' })
            expect(finished).to.deep.include(
                { event: 'finished', callId: starts.callId, output: { password: '[REDACTED]', a: 1 } })
            expect(finished.durationMs).to.be.a('number')
            expect(finished).to.not.have.any.keys('description', 'capability', 'componentDescription')
        })

        it('should have no description in the old form', async () => {
            const logDir = startLog({ flow: true })
            new OldService().list()
            expect((await readEvents(logDir))[0])
                .to.not.have.any.keys('description', 'capability', 'componentDescription', 'input')
        })

        it('should have the input as it was at the start', async () => {
            const logDir = startLog({ flow: true })
            new TagService().change({ a: 1 })
            const [starts, finished] = await readEvents(logDir)
            expect(starts.input).to.deep.equal([{ a: 1 }])
            expect(finished.output).to.deep.equal({ a: 2 })
        })

        it('should share a new request ID outside a request', async () => {
            const logDir = startLog({ flow: true })
            const inner = traced('A.inner', () => 1)
            traced('A.outer', () => inner())()
            const events = await readEvents(logDir)
            expect(events[0].requestId).to.match(/^[0-9a-f]{12}$/)
            expect(new Set(events.map(event => event.requestId)).size).to.equal(1)
        })
    })

    describe('caller', () => {
        const validate = traced('OrderService.validate', async (fails: boolean) => {
            await sleep(3)
            if (fails) throw new Error('invalid')
        })
        const loadCustomer = traced('CustomerRepository.load', async () => { await sleep(1) })
        const ways: Record<string, () => Promise<unknown>> = {
            'one after the other': async () => { await validate(false); await loadCustomer() },
            'at the same time': () => Promise.all([validate(false), loadCustomer()]),
            'after an error': async () => { await validate(true).catch(() => { }); await loadCustomer() }
        }

        for (const [name, way] of Object.entries(ways)) {
            it(`should be right for calls ${name}`, async () => {
                const logDir = startLog({ flow: true })
                await traced('OrderService.create', way)()
                const [create, ...others] = (await readEvents(logDir)).filter(event => event.event === 'starts')
                expect(others.map(event => event.method)).to.deep.equal(['validate', 'load'])
                expect(others.map(event => event.callerId)).to.deep.equal([create.callId, create.callId])
            })
        }
    })

    describe('unchanged behaviour', () => {
        it('should keep values, this and arguments', () => {
            startLog({ flow: true })
            expect(new TagService().double(4)).to.equal(8)
            const add = traced('Math.add', (a: number, b: number) => a + b)
            const sum: number = add(1, 2)
            expect(sum).to.equal(3)
            // @ts-expect-error the type of the function is kept, so a text is not accepted
            add('1', 2)
        })

        it('should keep promises and errors, with the flow on and off', async () => {
            for (const flow of [true, false]) {
                startLog({ flow })
                const promise = Promise.resolve(1)
                const error = new Error('no')
                expect(new TagService().list(promise)).to.equal(promise)
                expect(await traced('A.b', async () => { throw error })().catch((e: unknown) => e)).to.equal(error)
                let thrown
                try { new TagService().fail(error) } catch (e) { thrown = e }
                expect(thrown).to.equal(error)
            }
        })

        it('should record a rejection as failed', async () => {
            const logDir = startLog({ flow: true })
            await traced('A.b', async () => { throw new TypeError('no Bearer abc') })().catch(() => { })
            expect((await readEvents(logDir))[1]).to.deep.include(
                { event: 'failed', error: { name: 'TypeError', message: 'no [REDACTED]' } })
        })

        it('should not run a query that is returned without await', async () => {
            const logDir = startLog({ flow: true })
            let calls = 0
            const query = { then: () => { calls++ } }
            expect(new TagService().list(query)).to.equal(query)
            expect((await readEvents(logDir))[2].output).to.equal('[Thenable]')
            expect(calls).to.equal(0)
        })

        it('should go on when the log fails', () => {
            startLog({ flow: true })
            sinon.stub(console, 'error')
            sinon.stub(describeModule, 'describeValue').throws(new Error('broken'))
            expect(new TagService().double(4)).to.equal(8)
        })
    })

    describe('component', () => {
        class Repository {
            table = ''
            @loggedMethod('finds documents')
            find() { return [] }
        }
        const resource = (self: any) => ({ kind: 'database', name: 'shop', table: self.table })
        component({ name: 'Repository', capability: 'data', resource })(Repository)

        @component({ name: 'TagRepository' })
        class TagRepository extends Repository { table = 'tags' }

        @component({ name: 'OrderRepository', capability: 'orders', layer: FlowLayer.Domain })
        class OrderRepository extends Repository { table = 'orders' }

        it('should name calls of a base class after the subclass', async () => {
            const logDir = startLog({ flow: true })
            new TagRepository().find()
            new OrderRepository().find()
            const events = await readEvents(logDir)
            expect(events.map(({ event, component, layer, capability, resource }) =>
                [event, component, layer, capability, resource?.table])).to.deep.equal([
                ['starts', 'TagRepository', 'infrastructure', 'data', 'tags'],
                ['finished', 'TagRepository', 'infrastructure', undefined, 'tags'],
                ['starts', 'OrderRepository', 'domain', 'orders', 'orders'],
                ['finished', 'OrderRepository', 'domain', undefined, 'orders']
            ])
        })

        it('should have layer and resource on notes and failures too', async () => {
            const logDir = startLog({ flow: true })
            @component({ name: 'PriceCalculator', layer: FlowLayer.Domain, resource: { kind: 'file', name: 'p' } })
            class PriceCalculator {
                @loggedMethod() static calculate() { info('note'); throw new Error('no') }
            }
            expect(() => PriceCalculator.calculate()).to.throw('no')
            const events = await readEvents(logDir)
            expect(events.map(event => event.layer)).to.deep.equal(['domain', 'domain', 'domain'])
            expect(events[2].resource).to.deep.equal({ kind: 'file', name: 'p' })
        })

        it('should go on without a resource when its function throws', async () => {
            const logDir = startLog({ flow: true })
            component({ name: 'BrokenRepository', resource: () => { throw new Error('no') } })(BrokenRepository)
            expect(new BrokenRepository().find()).to.deep.equal([])
            expect((await readEvents(logDir))[0]).to.include({ component: 'BrokenRepository' })
                .and.not.have.property('resource')
        })
        class BrokenRepository extends Repository { }

        it('should warn once about a capability the application does not have', async () => {
            const known = startLog({ capabilities: { data: 'd' } })
            new OrderRepository().find()
            new OrderRepository().find()
            new TagRepository().find()
            const lines = await readLines(known)
            expect(lines.filter(line => line.includes(' warn '))).to.have.length(1)
            expect(lines.join('\n')).to.contain('"orders"')
            expect(lines).to.have.length(4)

            const unchecked = startLog()
            new OrderRepository().find()
            expect((await readLines(unchecked)).filter(line => line.includes(' warn '))).to.deep.equal([])
        })
    })

    describe('info', () => {
        it('should belong to the current call with the flow off too', async () => {
            const logDir = startLog()
            new TagService().list()
            expect(await texts(logDir)).to.deep.equal([
                '[TagService] [list] starts - lists all tags', '[TagService] [list] note - cache was empty'
            ])
        })

        it('should be a plain line outside a call', async () => {
            const logDir = startLog({ flow: true })
            info('alone')
            const [line] = await readLines(logDir)
            expect(line).to.match(/ info \(-\): alone$/)
        })
    })
})
