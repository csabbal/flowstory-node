import { expect } from 'chai'
import { getConfig, resolveConfig, setConfig } from './config'

describe('config', () => {
    it('should use the defaults when only the app is given', () => {
        const { config, warnings } = resolveConfig({ app: 'a' }, {})
        expect(config).to.deep.equal({
            app: 'a', logDir: './logs', level: 'info', flow: false, maxLength: 300, maskKeys: [], console: true,
            description: '', version: '', capabilities: {}, initialized: true
        })
        expect(warnings).to.deep.equal([])
    })

    it('should read the environment', () => {
        const env = { LOG_LEVEL: 'debug', FLOWSTORY_ENABLED: 'true', FLOWSTORY_MAX_LENGTH: '0' }
        expect(resolveConfig({ app: 'a' }, env).config).to.include({ level: 'debug', flow: true, maxLength: 0 })
    })

    it('should prefer options to the environment', () => {
        const env = { LOG_LEVEL: 'debug', FLOWSTORY_ENABLED: 'true' }
        const { config } = resolveConfig({ app: 'a', level: 'warn', flow: false }, env)
        expect(config).to.include({ level: 'warn', flow: false })
    })

    it('should fall back to the defaults with a warning for invalid values', () => {
        const { config, warnings } = resolveConfig({ app: 'a' }, { LOG_LEVEL: 'loud', FLOWSTORY_MAX_LENGTH: '-5' })
        expect(config).to.include({ level: 'info', maxLength: 300 })
        expect(warnings).to.have.length(2)
    })

    it('should treat empty environment values as not set', () => {
        const { config, warnings } = resolveConfig({ app: 'a' }, { LOG_LEVEL: '', FLOWSTORY_MAX_LENGTH: '' })
        expect(config).to.include({ level: 'info', maxLength: 300 })
        expect(warnings).to.deep.equal([])
    })

    it('should warn when the flow is on in production', () => {
        const { warnings } = resolveConfig({ app: 'a', flow: true }, { NODE_ENV: 'production' })
        expect(warnings).to.have.length(1)
        expect(warnings[0]).to.contain('production')
    })

    it('should warn when the level hides the flow', () => {
        const { warnings } = resolveConfig({ app: 'a', flow: true, level: 'error' }, {})
        expect(warnings).to.have.length(1)
        expect(warnings[0]).to.contain('info')
    })

    it('should give defaults before setConfig and the set config afterwards', () => {
        setConfig(undefined)
        expect(getConfig().initialized).to.equal(false)
        const { config } = resolveConfig({ app: 'a' }, {})
        setConfig(config)
        expect(getConfig()).to.equal(config)
        setConfig(undefined)
    })
})
