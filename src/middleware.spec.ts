import { expect } from 'chai'
import express, { NextFunction, Request, Response } from 'express'
import { request as httpRequest, Server } from 'http'
import { AddressInfo } from 'net'
import multer from 'multer'
import { setConfig } from './config'
import { initId, storage } from './context'
import { closeFlowStory } from './logger'
import { flowStoryMiddleware, keepContext } from './middleware'
import { dataOf, readEvents, readLines, startLog, textOf } from './testHelpers'

describe('middleware', () => {
    let server: Server
    let url: string

    before(done => {
        const app = express()
        const upload = multer({ storage: multer.memoryStorage() })
        const context = (_req: Request, res: Response) => { res.json(storage.getStore() ?? null) }
        app.use(express.json())
        app.use(flowStoryMiddleware)
        app.all('/api/x', context)
        app.get('/api/status/:status', (req, res) => { res.sendStatus(Number(req.params.status)) })
        app.get('/api/never', () => { })
        app.post('/plain', upload.single('f'), context)
        app.post('/kept', keepContext(upload.single('f')), context)
        app.post('/wrong', keepContext(upload.single('other')), context)
        app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
            res.status(418).json({ message: error.message, requestId: storage.getStore()?.requestId })
        })
        server = app.listen(0, () => {
            url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
            done()
        })
    })

    after(done => {
        server.closeAllConnections()
        server.close(() => done())
    })

    afterEach(async () => {
        await closeFlowStory()
        setConfig(undefined)
    })

    /** The answer can arrive before the server has written its last line */
    const settled = () => new Promise(resolve => setTimeout(resolve, 20))

    const post = (path: string, body: object, headers = {}) => fetch(url + path, {
        method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers }
    })

    it('should take the request ID from the header and send it back', async () => {
        startLog()
        const response = await fetch(`${url}/api/x`, { headers: { 'FlowStory-Request-Id': 'abc-1' } })
        expect(response.headers.get('FlowStory-Request-Id')).to.equal('abc-1')
        expect((await response.json() as any).requestId).to.equal('abc-1')
    })

    it('should create a new ID when there is no valid one', async () => {
        startLog()
        for (const id of [undefined, '', 'a b', 'init-abc', 'a'.repeat(65)]) {
            const headers: Record<string, string> = id === undefined ? {} : { 'FlowStory-Request-Id': id }
            const response = await fetch(`${url}/api/x`, { headers })
            expect(response.headers.get('FlowStory-Request-Id')).to.match(/^[0-9a-f]{12}$/)
        }
    })

    it('should write readable access lines, with secrets masked', async () => {
        const logDir = startLog()
        await post('/api/x?token=t1', { name: 'n', password: 'p1' })
        await fetch(`${url}/api/x`)
        await settled()
        const lines = await readLines(logDir)
        const texts = lines.map(textOf)
        expect(texts.slice(0, 2)).to.deep.equal([
            '--> POST /api/x?token=[REDACTED]', '--> POST body: {"name":"n","password":"[REDACTED]"}'
        ])
        expect(texts[2]).to.match(/^<-- POST \/api\/x\?token=\[REDACTED\] 200 - \d+ms$/)
        expect(texts.slice(3).map(text => text.split(' ').slice(0, 3).join(' '))).to.deep.equal(
            ['--> GET /api/x', '<-- GET /api/x'])
        expect(lines.map(dataOf)).to.deep.equal(
            [{ v: 1, initId }, undefined, undefined, { v: 1, initId }, undefined])
    })

    it('should record the request with the flow on', async () => {
        const logDir = startLog({ flow: true })
        await post('/api/x?a=1', { b: 2 }, { 'FlowStory-Request-Id': 'r1', 'FlowStory-Caller-Id': 'c9' })
        await settled()
        const [starts, finished, ...rest] = await readEvents(logDir)
        expect(rest).to.deep.equal([])
        expect(starts).to.deep.include({
            event: 'starts', initId, requestId: 'r1', callerId: 'c9', component: 'HTTP', componentType: 'http',
            layer: 'interface', method: 'POST /api/x', input: { query: { a: '1' }, body: { b: 2 } }
        })
        expect(finished).to.deep.include({ event: 'finished', callId: starts.callId, output: { status: 200 } })
        expect(finished.durationMs).to.be.a('number')
        expect(finished).to.not.have.property('initId')
    })

    it('should mask a token in the path, in the data too', async () => {
        const logDir = startLog({ flow: true })
        await fetch(`${url}/api/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc`)
        await settled()
        expect((await readLines(logDir)).join('\n')).to.contain('/api/reset/[REDACTED]').and.not.contain('eyJ')
    })

    it('should have no caller when the header is missing or invalid', async () => {
        const logDir = startLog({ flow: true })
        await fetch(`${url}/api/x`)
        await fetch(`${url}/api/x`, { headers: { 'FlowStory-Caller-Id': 'a b' } })
        await settled()
        expect((await readEvents(logDir)).map(event => event.callerId)).to.deep.equal([null, null, null, null])
    })

    it('should count an answer of 400 and higher as failed', async () => {
        const logDir = startLog({ flow: true })
        for (const status of [304, 400, 409, 500]) await fetch(`${url}/api/status/${status}`)
        await settled()
        const ends = (await readEvents(logDir)).filter(event => event.event !== 'starts')
        expect(ends.map(event => event.event)).to.deep.equal(['finished', 'failed', 'failed', 'failed'])
        expect(ends[2]).to.deep.include({
            error: { name: 'HTTP', message: 'status 409' }, output: { status: 409 }
        })
    })

    it('should end a request whose client goes away', async () => {
        const logDir = startLog({ flow: true })
        const request = httpRequest(`${url}/api/never`).on('error', () => { })
        request.end()
        await settled()
        request.destroy()
        await settled()
        const lines = await readLines(logDir)
        expect(textOf(lines[1])).to.match(/^<-- GET \/api\/never aborted - \d+ms$/)
        expect(dataOf(lines[1])).to.deep.include(
            { event: 'failed', error: { name: 'HTTP', message: 'connection closed' } })
    })

    describe('uploads', () => {
        const upload = (path: string) => {
            const form = new FormData()
            form.append('f', new Blob(['x'.repeat(100_000)]), 'a.txt')
            return fetch(url + path, { method: 'POST', body: form, headers: { 'FlowStory-Request-Id': 'up-1' } })
                .then(response => response.json() as any)
        }

        it('should lose the context with multer before 2.5, which is why keepContext exists', async () => {
            startLog()
            expect(await upload('/plain')).to.equal(null)
        })

        it('should keep the context', async () => {
            startLog({ flow: true })
            const context = await upload('/kept')
            expect(context.requestId).to.equal('up-1')
            expect(context.callId).to.match(/^[0-9a-f]{12}$/)
        })

        it('should pass on errors', async () => {
            startLog()
            expect(await upload('/wrong')).to.deep.equal({ message: 'Unexpected field', requestId: 'up-1' })
        })
    })
})
