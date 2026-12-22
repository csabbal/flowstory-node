import { getConfig } from './config'
import { maskText } from './describe'
import { writeInit } from './logger'
import { observe } from './observe'
import { safely } from './safely'
import { InitializedResource } from './types'

const resources = new Map<string, InitializedResource>()

/**
 * Method decorator for the method that opens a database, a folder or another resource: logs how long it took
 * and remembers its status. Arguments and error messages are never recorded, they may contain passwords.
 * @param {string} kind for example 'database' or 'filesystem'
 * @param {string | Function} name the name, or a function that gets the instance and returns the name
 */
export function loggedInit(kind: string, name: string | ((self: any) => string)): MethodDecorator {
    return (_target, key, descriptor: PropertyDescriptor) => {
        const original = descriptor.value
        descriptor.value = function (this: unknown, ...args: unknown[]) {
            const onEnd = safely(() => startOpening(kind, nameOf(this, name)))
            return observe(() => original.apply(this, args), end => safely(() => onEnd?.('error' in end)))
        }
        Object.defineProperty(descriptor.value, 'name', { value: String(key), configurable: true })
    }
}

function nameOf(self: unknown, name: string | ((self: any) => string)): string {
    try {
        return maskText(String((typeof name === 'function' ? name(self) : name) || 'unknown'))
    } catch {
        return 'unknown'
    }
}

function startOpening(kind: string, name: string) {
    const text = `[${kind}] [${name}]`
    const key = JSON.stringify([kind, name])
    const startedAt = performance.now()
    const resource: InitializedResource = {
        app: getConfig().app, kind, name, status: 'starting', startedAt: new Date().toISOString(), durationMs: null
    }
    resources.set(key, resource)
    writeInit(`${text} starts`)
    return (hasFailed: boolean) => {
        const durationMs = Math.round(performance.now() - startedAt)
        // an older attempt that ends late must not overwrite the status of a newer one
        if (resources.get(key) === resource) {
            resources.set(key, { ...resource, status: hasFailed ? 'failed' : 'ready', durationMs })
        }
        writeInit(`${text} ${hasFailed ? 'failed' : 'finished'} - ${durationMs}ms`)
    }
}

/**
 * The resources that were opened with loggedInit
 * @returns {InitializedResource[]} copies, in the order they were first seen
 */
export function getResources(): InitializedResource[] {
    return [...resources.values()].map(resource => ({ ...resource }))
}

/** Forgets all resources, for tests */
export function clearResources(): void {
    resources.clear()
}

/**
 * Express handler that answers with the application and its resources. The package adds no route: add one
 * behind the login of the application.
 */
export function resourcesHandler(_req: any, res: any): void {
    res.json({ app: getConfig().app, resources: getResources() })
}
