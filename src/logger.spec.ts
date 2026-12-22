import { expect } from 'chai'
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import sinon from 'sinon'
import { setConfig } from './config'
import { initId, newId, storage } from './context'
import { closeFlowStory, componentTypeOf, defaultLayerOf, initFlowStory, logger, writeFlow } from './logger'
import { dataOf, readLines, startLog, textOf } from './testHelpers'
import { FlowEventType, FlowLayer } from './types'

const event = {
    event: FlowEventType.Starts, requestId: 'r1', callId: 'c1', callerId: null, component: 'TagService', method: 'list'
}

describe('logger', () => {
    afterEach(async () => {
        await closeFlowStory()
        setConfig(undefined)
        sinon.restore()
    })

    it('should write readable lines without colours to the daily log', async () => {
        const logDir = startLog()
        storage.run({ requestId: 'r1', callId: null }, () => logger.info('hello'))
        logger.info('outside')
        const lines = await readLines(logDir)
        expect(lines[0]).to.match(/^\d{4}-\d\d-\d\dT[\d:.]+Z info \(r1\): hello$/)
        expect(lines[1]).to.match(/ info \(-\): outside$/)
        expect(readdirSync(logDir).some(name => /^info-\d{8}\.log$/.test(name))).to.equal(true)
    })

    it('should write errors to both logs, and only once at level error', async () => {
        const both = startLog()
        logger.error('x')
        expect((await readLines(both)).map(textOf)).to.deep.equal(['x'])
        expect((await readLines(both, 'error-')).map(textOf)).to.deep.equal(['x'])

        const one = startLog({ level: 'error' })
        logger.error('x')
        logger.info('hidden')
        expect((await readLines(one, 'error-')).map(textOf)).to.deep.equal(['x'])
        expect(readdirSync(one).filter(name => name.endsWith('.log'))).to.have.length(1)
    })

    it('should write stacks, and mask objects and texts', async () => {
        const logDir = startLog()
        logger.info(new Error('boom Bearer abc'))
        logger.info({ password: 'x' })
        logger.info('Bearer abc')
        const text = (await readLines(logDir)).join('\n')
        expect(text).to.contain('Error: boom [REDACTED]').and.to.contain('logger.spec.ts')
        expect(text).to.contain('{"password":"[REDACTED]"}').and.to.not.contain('abc')
    })

    it('should not let a text look like data or like another line', async () => {
        const logDir = startLog()
        logger.info('a | data={"v":1}')
        logger.info('b\n2026-12-20T10:15:02.123Z info (r9): forged')
        const lines = await readLines(logDir)
        expect(textOf(lines[0])).to.equal('a | data ={"v":1}')
        expect(lines[2]).to.match(/^ 2026/)
    })

    describe('writeFlow', () => {
        it('should add the data on one line with the flow on', async () => {
            const logDir = startLog({ flow: true })
            writeFlow('t', { ...event, input: 'a\nb' })
            writeFlow('two\nlines | data={}', event)
            const lines = await readLines(logDir)
            expect(lines).to.have.length(2)
            expect(lines[0]).to.contain(' info (r1): t | data={')
            const [first, second] = lines.map(dataOf)
            expect(first).to.deep.include({
                v: 1, app: 'shop-api', input: 'a\nb', componentType: 'service', layer: 'domain', event: 'starts'
            })
            expect(second.seq).to.be.greaterThan(first.seq)
            expect(textOf(lines[1])).to.equal('two lines | data ={}')
        })

        it('should keep a given layer and component type', async () => {
            const logDir = startLog({ flow: true })
            writeFlow('t', { ...event, layer: FlowLayer.Application, componentType: 'message' })
            expect(dataOf((await readLines(logDir))[0]))
                .to.include({ layer: 'application', componentType: 'message' })
        })

        it('should write only the text with the flow off, and the init ID when there is one', async () => {
            const logDir = startLog()
            writeFlow('t', event)
            writeFlow('--> GET /', { ...event, initId })
            const lines = await readLines(logDir)
            expect(lines[0]).to.match(/ info \(r1\): t$/)
            expect(dataOf(lines[1])).to.deep.equal({ v: 1, initId })
        })
    })

    it('should find the type and the layer of a component', () => {
        const names = ['HTTP', 'TagController', 'TagService', 'TagRepository', 'DmsClient', 'Foo']
        expect(names.map(componentTypeOf))
            .to.deep.equal(['http', 'controller', 'service', 'repository', 'client', 'other'])
        expect(names.map(componentTypeOf).map(defaultLayerOf)).to.deep.equal(
            ['interface', 'application', 'domain', 'infrastructure', 'infrastructure', 'unknown'])
        expect(defaultLayerOf('message')).to.equal('interface')
    })

    it('should create IDs', () => {
        expect(newId()).to.match(/^[0-9a-f]{12}$/).and.not.equal(newId())
        expect(initId).to.match(/^init-[0-9a-f]{12}$/)
    })

    describe('app line', () => {
        it('should describe the app at its start, with the flow on and off', async () => {
            for (const flow of [true, false]) {
                const about = { description: 'Web shop', version: '1.4.0', capabilities: { orders: 'placing orders' } }
                const [line] = await readLines(startLog({ flow, ...about }), 'info-', true)
                expect(line).to.contain(` info (${initId}): [app] [shop-api] starts - Web shop | data=`)
                expect(dataOf(line)).to.deep.equal({ v: 1, app: 'shop-api', ...about })
            }
        })

        it('should leave out what is not set', async () => {
            const [line] = await readLines(startLog(), 'info-', true)
            expect(textOf(line)).to.equal('[app] [shop-api] starts')
            expect(dataOf(line)).to.deep.equal({ v: 1, app: 'shop-api' })
        })
    })

    it('should write the warnings of the settings', async () => {
        const text = (await readLines(startLog({ level: 'info', maxLength: -1 }))).join('\n')
        expect(text).to.contain(' warn (').and.to.contain('maximum length')
    })

    it('should create nothing before initFlowStory', () => {
        const before = process.cwd()
        const folder = mkdtempSync(join(tmpdir(), 'flowstory-'))
        const write = sinon.stub(console, 'log')
        const stdout = sinon.stub((console as any)._stdout, 'write').returns(true)
        process.chdir(folder)
        try {
            logger.info('early')
        } finally {
            process.chdir(before)
            stdout.restore()
            write.restore()
        }
        expect(existsSync(join(folder, 'logs'))).to.equal(false)
        expect(stdout.called || write.called).to.equal(true)
    })

    it('should not throw when the log folder can not be written', async () => {
        const file = join(mkdtempSync(join(tmpdir(), 'flowstory-')), 'file')
        writeFileSync(file, '')
        const stderr = sinon.stub(console, 'error')
        initFlowStory({ app: 'a', console: false, logDir: join(file, 'logs') })
        logger.info('x')
        await closeFlowStory()
        expect(stderr.called).to.equal(true)
    })

    it('should be one stable object, so it can be imported early and spied on', async () => {
        const { info } = logger
        const logDir = startLog()
        info('x')
        const spy = sinon.spy(logger, 'info')
        logger.info('y')
        expect(spy.calledOnceWith('y')).to.equal(true)
        expect((await readLines(logDir)).map(textOf)).to.deep.equal(['x', 'y'])
    })
})
