import axios from 'axios'
import { expect } from 'chai'
import { createServer, IncomingHttpHeaders, Server } from 'http'
import { AddressInfo } from 'net'
import { connectAxios } from './axios'
import { traced } from './calls'
import { setConfig } from './config'
import { storage } from './context'
import { closeFlowStory } from './logger'
import { dataOf, readEvents, readLines, startLog, textOf } from './testHelpers'

describe('connectAxios', () => {
    let server: Server
    let host: string
    let received: IncomingHttpHeaders

    before(done => {
        server = createServer((req, res) => {
            received = req.headers
            res.statusCode = req.url?.includes('missing') ? 404 : 201
            res.end('{}')
        }).listen(0, '127.0.0.1', () => {
            host = `127.0.0.1:${(server.address() as AddressInfo).port}`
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

    const client = () => connectAxios(axios.create({ baseURL: `http://${host}/api/` }))
    const inRequest = <T>(fn: () => T) => storage.run({ requestId: 'r1', callId: null }, fn)

    it('should return the same client', () => {
        const instance = axios.create()
        expect(connectAxios(instance)).to.equal(instance)
    })

    it('should send only the request ID with the flow off', async () => {
        const logDir = startLog()
        await inRequest(() => client().post('/file', { a: 1 }))
        expect(received).to.include({ 'flowstory-request-id': 'r1' }).and.not.have.property('flowstory-caller-id')
        const lines = await readLines(logDir)
        expect(lines.map(textOf)).to.deep.equal(['[HttpClient] [POST /api/file] starts'])
        expect(dataOf(lines[0])).to.equal(undefined)
    })

    it('should record the call and send its ID with the flow on', async () => {
        const logDir = startLog({ flow: true })
        const upload = traced('FileService.upload', () => client().post('/file?x=1', { password: 'p', a: 1 }))
        await inRequest(upload)
        const events = await readEvents(logDir)
        const [service, starts] = events
        expect(starts).to.deep.include({
            event: 'starts', requestId: 'r1', callerId: service.callId, component: 'HttpClient',
            componentType: 'client', layer: 'infrastructure', method: 'POST /api/file', target: host,
            input: { body: { password: '[REDACTED]', a: 1 } }
        })
        expect(received['flowstory-caller-id']).to.equal(starts.callId)
        const finished = events.find(event => event.event === 'finished' && event.callId === starts.callId)
        expect(finished).to.deep.include({ output: { status: 201 }, target: host })
        expect(finished?.durationMs).to.be.a('number')
    })

    it('should record an answer of 400 and higher as failed, and pass on the error', async () => {
        const logDir = startLog({ flow: true })
        const error: any = await inRequest(() => client().get('/missing').catch(e => e))
        expect(axios.isAxiosError(error)).to.equal(true)
        expect(error.response.status).to.equal(404)
        await inRequest(() => client().get('/missing', { validateStatus: () => true }))
        const [, thrown, , accepted] = await readEvents(logDir)
        expect(thrown).to.deep.include({ event: 'failed', output: { status: 404 } })
        expect(thrown.error?.name).to.equal('AxiosError')
        expect(accepted).to.deep.include({
            event: 'failed', output: { status: 404 }, error: { name: 'HTTP', message: 'status 404' }
        })
    })

    it('should record a refused connection as failed', async () => {
        const logDir = startLog({ flow: true })
        const error: any = await inRequest(() => client().get('http://127.0.0.1:1/x').catch(e => e))
        expect(error.code).to.equal('ECONNREFUSED')
        const [starts, failed] = await readEvents(logDir)
        expect(starts.target).to.equal('127.0.0.1:1')
        expect(failed).to.deep.include({ event: 'failed', callId: starts.callId })
        expect(failed.error?.message).to.contain('ECONNREFUSED')
    })

    it('should send the headers of the caller unchanged and never log them', async () => {
        const logDir = startLog({ flow: true })
        await inRequest(() => client().get('/x', { headers: { Authorization: 'Bearer abc', 'X-Own': 'own-value' } }))
        expect(received).to.include({ authorization: 'Bearer abc', 'x-own': 'own-value' })
        expect((await readLines(logDir)).join()).to.not.contain('abc').and.not.contain('own-value')
    })

    it('should add and record nothing outside a request', async () => {
        const logDir = startLog({ flow: true })
        await client().get('/x')
        expect(received).to.not.have.any.keys('flowstory-request-id', 'flowstory-caller-id')
        expect(await readLines(logDir)).to.deep.equal([])
    })

    it('should record a call once when the client is connected twice', async () => {
        const logDir = startLog({ flow: true })
        await inRequest(() => connectAxios(client()).get('/x'))
        expect(await readEvents(logDir)).to.have.length(2)
    })
})
