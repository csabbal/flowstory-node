import { expect } from 'chai'
import express from 'express'
import { AddressInfo } from 'net'
import { component } from './component'
import { setConfig } from './config'
import { initId, storage } from './context'
import { clearResources, getResources, loggedInit, resourcesHandler } from './init'
import { closeFlowStory } from './logger'
import { dataOf, readLines, startLog, textOf } from './testHelpers'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const secret = 'mongodb://u:secretpw@h'
const texts = (lines: string[]) => lines.map(line => textOf(line).replace(/\d+ms/, 'Nms'))

class App {
    constructor(private readonly database = 'blog') { }

    @loggedInit('database', self => self.database)
    async connect(_uri?: string) { await sleep(5) }

    @loggedInit('database', self => self.database)
    async refuse(error: Error, _uri?: string) { throw error }

    @loggedInit('filesystem', './uploads')
    prepare() { return 5 }

    @loggedInit('cache', self => self.missing.name)
    broken() { return 'done' }
}

describe('loggedInit', () => {
    beforeEach(clearResources)
    afterEach(async () => {
        await closeFlowStory()
        setConfig(undefined)
    })

    it('should follow a resource while it is opened', async () => {
        const logDir = startLog()
        const opening = new App().connect(secret)
        expect(getResources()[0]).to.include(
            { app: 'shop-api', kind: 'database', name: 'blog', status: 'starting', durationMs: null })
        await opening
        const [ready] = getResources()
        expect(ready.status).to.equal('ready')
        expect(ready.durationMs).to.be.greaterThan(0)
        expect(ready.startedAt).to.match(/^\d{4}-\d\d-\d\dT.*Z$/)
        const lines = await readLines(logDir)
        expect(texts(lines)).to.deep.equal(['[database] [blog] starts', '[database] [blog] finished - Nms'])
        expect(lines.every(line => line.includes(`(${initId})`) && dataOf(line) === undefined)).to.equal(true)
        expect(lines.join()).to.not.contain('secretpw')
    })

    it('should use the init ID inside a request too, with the flow on', async () => {
        const logDir = startLog({ flow: true })
        await storage.run({ requestId: 'r1', callId: null }, () => new App().connect())
        const lines = await readLines(logDir)
        expect(lines).to.have.length(2)
        expect(lines.every(line => line.includes(`(${initId})`))).to.equal(true)
    })

    it('should tell a failure without its message, and pass on the error', async () => {
        const logDir = startLog()
        const error = new Error(`can not connect to ${secret}`)
        expect(await new App().refuse(error, secret).catch(e => e)).to.equal(error)
        expect(getResources()[0].status).to.equal('failed')
        const lines = await readLines(logDir)
        expect(texts(lines)).to.deep.equal(['[database] [blog] starts', '[database] [blog] failed - Nms'])
        expect(lines.join() + JSON.stringify(getResources())).to.not.contain('secretpw').and.not.contain('connect')
    })

    it('should keep a synchronous method synchronous', () => {
        startLog()
        expect(new App().prepare()).to.equal(5)
        expect(getResources()[0]).to.include({ kind: 'filesystem', name: './uploads', status: 'ready' })
    })

    it('should keep one entry per kind and name', async () => {
        startLog()
        await new App().refuse(new Error('no')).catch(() => { })
        await new App('other').connect()
        await new App().connect()
        expect(getResources().map(({ name, status }) => [name, status]))
            .to.deep.equal([['blog', 'ready'], ['other', 'ready']])
    })

    it('should go on when the name can not be read, and hide a login in it', async () => {
        startLog()
        expect(new App().broken()).to.equal('done')
        await new App(secret).connect()
        expect(getResources().map(({ name }) => name)).to.deep.equal(['unknown', 'mongodb://[REDACTED]@h'])
    })

    it('should give copies', () => {
        startLog()
        new App().prepare()
        getResources()[0].name = 'changed'
        expect(getResources()[0].name).to.equal('./uploads')
    })

    it('should work together with component', () => {
        startLog()
        @component({ name: 'Files' })
        class Files { @loggedInit('filesystem', 'a') open() { return 1 } }
        expect(new Files().open()).to.equal(1)
    })

    it('should answer the list only where the developer adds a route', async () => {
        startLog()
        new App().prepare()
        const app = express()
        app.get('/mine', resourcesHandler)
        const server = app.listen(0)
        await new Promise(resolve => server.once('listening', resolve))
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        try {
            const answer = await fetch(`${url}/mine`).then(response => response.json())
            expect(answer).to.deep.equal({ app: 'shop-api', resources: getResources() })
            expect((await fetch(`${url}/flowstory/resources`)).status).to.equal(404)
        } finally {
            server.closeAllConnections()
            server.close()
        }
    })
})
