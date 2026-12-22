import { maskText } from './describe'
import { FlowLayer, Resource } from './types'

/** Describes a class for the log */
export interface ComponentOptions {
    /** The build may shorten the real name of the class */
    name: string
    /** The business ability it serves, one of those in initFlowStory */
    capability?: string
    /** Only when the layer that follows from the name is wrong */
    layer?: FlowLayer
    description?: string
    /** What the class reads and writes; a function gets the instance at every call */
    resource?: Resource | ((self: any) => Resource)
}

const described = new WeakMap<object, ComponentOptions>()

/**
 * Class decorator: says what a class is called in the log, what it serves and what it uses. It logs nothing by
 * itself; the methods need loggedMethod.
 * @param {ComponentOptions} options
 */
export function component(options: ComponentOptions): ClassDecorator {
    return target => { described.set(target, options) }
}

/**
 * The description of the class of an instance, or of a class itself. What a class does not set comes from
 * its base classes.
 * @param {unknown} self
 * @returns {Partial<ComponentOptions>} empty when nothing is described
 */
export function componentOf(self: unknown): Partial<ComponentOptions> {
    let result: Partial<ComponentOptions> = {}
    let target = typeof self === 'function' ? self : (self as object | undefined)?.constructor
    while (typeof target === 'function') {
        result = { ...described.get(target), ...result }
        target = Object.getPrototypeOf(target)
    }
    return result
}

/**
 * The resource a component uses, read now
 * @param {unknown} self the instance
 * @param {Partial<ComponentOptions>} options
 * @returns undefined when there is none, or when it can not be read
 */
export function resourceOf(self: unknown, { resource }: Partial<ComponentOptions>): Resource | undefined {
    try {
        const found = typeof resource === 'function' ? resource(self) : resource
        if (!found) return undefined
        const { kind, name, table } = found
        return {
            kind: String(kind),
            name: name === undefined || name === null ? null : maskText(String(name)),
            ...table && { table: String(table) }
        }
    } catch {
        return undefined
    }
}
