import { expect } from 'chai'
import { component, componentOf, resourceOf } from './component'
import { FlowLayer } from './types'

describe('component', () => {
    const resource = (self: any) => ({ kind: 'database', name: self.db, table: self.table, password: 'x' })

    @component({ name: 'Repository', capability: 'data', layer: FlowLayer.Domain, description: 'd', resource })
    class Repository { db = 'shop'; table = 'none' }

    @component({ name: 'TagRepository', capability: 'tagging' })
    class TagRepository extends Repository { table = 'tags' }

    class Plain extends TagRepository { }

    it('should give the data of the class of an instance', () => {
        expect(componentOf(new Repository())).to.include({ name: 'Repository', capability: 'data' })
    })

    it('should take over from the base class what is not set', () => {
        expect(componentOf(new TagRepository())).to.deep.equal({
            name: 'TagRepository', capability: 'tagging', layer: 'domain', description: 'd', resource
        })
        expect(componentOf(new Plain()).name).to.equal('TagRepository')
    })

    it('should work for the class itself, for static methods', () => {
        expect(componentOf(TagRepository).name).to.equal('TagRepository')
    })

    it('should give nothing for anything else', () => {
        for (const self of [undefined, null, 5, {}, Object.create(null), class { }]) {
            expect(componentOf(self)).to.deep.equal({})
        }
    })

    it('should read the resource at call time, and only its three names', () => {
        const tags = new TagRepository()
        expect(resourceOf(tags, componentOf(tags))).to.deep.equal({ kind: 'database', name: 'shop', table: 'tags' })
        tags.db = undefined as any
        expect(resourceOf(tags, componentOf(tags))).to.deep.equal({ kind: 'database', name: null, table: 'tags' })
    })

    it('should accept a plain value, and hide a login in it', () => {
        const folder = { kind: 'filesystem', name: './uploads' }
        expect(resourceOf(undefined, { resource: folder })).to.deep.equal(folder)
        expect(resourceOf(undefined, { resource: { kind: 'database', name: 'mongodb://u:p@h/db' } })?.name)
            .to.equal('mongodb://[REDACTED]@h/db')
    })

    it('should give no resource when there is none or its function throws', () => {
        expect(resourceOf({}, {})).to.equal(undefined)
        expect(resourceOf({}, { resource: () => { throw new Error('no') } })).to.equal(undefined)
        expect(resourceOf({}, { resource: () => undefined as any })).to.equal(undefined)
    })
})
