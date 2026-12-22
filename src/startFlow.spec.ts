import { expect } from 'chai'
import { setConfig } from './config'
import { initId, storage } from './context'
import { closeFlowStory } from './logger'
import { flowHeaders, startFlow } from './startFlow'
import { dataOf, readEvents, readLines, startLog, textOf } from './testHelpers'

const kafka = (headers?: Record<string, unknown>) => ({ type: 'kafka', name: 'image.uploaded', headers })
const context = () => storage.getStore()!

describe('startFlow', () => {
    afterEach(async () => {
        await closeFlowStory()
        setConfig(undefined)
    })

    it('should read the IDs from texts, buffers and arrays, with names in any case', async () => {
        const logDir = startLog({ flow: true })
        startFlow(kafka({ 'FlowStory-Request-Id': 'r1', 'FlowStory-Caller-Id': 'c1' }), () => { })
        startFlow(kafka({
            'flowstory-request-id': Buffer.from('r2'), 'FLOWSTORY-CALLER-ID': [Buffer.from('c2'), 'c3']
        }), () => { })
        const events = await readEvents(logDir)
        expect(events.map(event => [event.requestId, event.callerId]))
            .to.deep.equal([['r1', 'c1'], ['r1', 'c1'], ['r2', 'c2'], ['r2', 'c2']])
    })

    it('should create an ID when there is no valid one', () => {
        startLog({ flow: true })
        const wrong = { 'FlowStory-Request-Id': 'init-1', 'FlowStory-Caller-Id': {} }
        for (const headers of [undefined, null as any, {}, wrong]) {
            expect(startFlow(kafka(headers), context).requestId).to.match(/^[0-9a-f]{12}$/)
        }
    })

    it('should write lines like those of a request', async () => {
        const logDir = startLog()
        startFlow(kafka(), () => { })
        expect(() => startFlow({ type: 'job', name: 'clean\nup' }, () => { throw new Error('no') })).to.throw('no')
        const lines = await readLines(logDir)
        const texts = lines.map(line => textOf(line).replace(/\d+ms/, 'Nms'))
        expect(texts).to.deep.equal([
            '--> KAFKA image.uploaded', '<-- KAFKA image.uploaded ok - Nms',
            '--> JOB clean up', '<-- JOB clean up error - Nms'
        ])
        expect(lines.map(dataOf)).to.deep.equal([{ v: 1, initId }, undefined, { v: 1, initId }, undefined])
    })

    it('should record the flow', async () => {
        const logDir = startLog({ flow: true })
        await startFlow(kafka(), async () => { })
        await startFlow(kafka(), async () => { throw new TypeError('no') }).catch(() => { })
        const [starts, finished, , failed] = await readEvents(logDir)
        expect(starts).to.include({
            event: 'starts', initId, component: 'KAFKA', method: 'image.uploaded', componentType: 'message',
            layer: 'interface', callerId: null
        })
        expect(finished).to.include({ event: 'finished', callId: starts.callId })
        expect(failed).to.deep.include({ event: 'failed', error: { name: 'TypeError', message: 'no' } })
    })

    it('should not change results, promises and errors', async () => {
        startLog({ flow: true })
        const error = new Error('no')
        const promise = Promise.resolve(1)
        expect(startFlow(kafka(), () => 5)).to.equal(5)
        expect(startFlow(kafka(), () => promise)).to.equal(promise)
        expect(() => startFlow(kafka(), () => { throw error })).to.throw(error)
        expect(await startFlow(kafka(), async () => { throw error }).catch(e => e)).to.equal(error)
    })

    it('should keep flows apart that run at the same time or inside a request', async () => {
        startLog()
        const later = async () => {
            await new Promise(resolve => setTimeout(resolve, 5))
            return context().requestId
        }
        const flow = (id: string) => startFlow(kafka({ 'FlowStory-Request-Id': id }), later)
        expect(await Promise.all([flow('r1'), flow('r2')])).to.deep.equal(['r1', 'r2'])

        await storage.run({ requestId: 'outer', callId: null }, async () => {
            expect(startFlow({ type: 'job', name: 'a' }, context).requestId).to.not.equal('outer')
            expect(await flow('r3')).to.equal('r3')
            expect(context().requestId).to.equal('outer')
        })
    })

    it('should give the IDs for a message', () => {
        startLog({ flow: true })
        expect(flowHeaders()).to.deep.equal({})
        startFlow(kafka({ 'FlowStory-Request-Id': 'r1' }), () => {
            expect(flowHeaders()).to.deep.equal(
                { 'FlowStory-Request-Id': 'r1', 'FlowStory-Caller-Id': context().callId })
        })
        startLog()
        startFlow(kafka({ 'FlowStory-Request-Id': 'r1' }), () => {
            expect(flowHeaders()).to.deep.equal({ 'FlowStory-Request-Id': 'r1' })
        })
    })
})
