import { ComponentOptions, componentOf, resourceOf } from './component'
import { getConfig } from './config'
import { newId, storage } from './context'
import { describe, describeValue } from './describe'
import { describeError } from './flow'
import { componentTypeOf, defaultLayerOf, logger, reportProblem, writeFlow } from './logger'
import { End, observe } from './observe'
import { FlowContext, FlowEventType, RunningCall } from './types'

type AnyFunction = (...args: any[]) => any

/** A call that is about to be recorded */
interface TrackedCall {
    component: string
    method: string
    description?: string
    about?: Partial<ComponentOptions>
}

const NAME_IN_BRACKETS = /^\s*\[([^\]]*)\]/
const warnedCapabilities = new Set<string>()

/** Runs a step of the logging; if it fails, the application goes on */
function safely<T>(step: () => T): T | undefined {
    try {
        return step()
    } catch (error) {
        reportProblem(error as Error)
        return undefined
    }
}

/**
 * Runs a function and records it as a call. Everything started inside it has this call as its caller.
 * @param {TrackedCall} call
 * @param {Function} fn
 * @param {unknown} self the "this" of the function
 * @param {unknown[]} args
 * @returns the result of the function, unchanged
 */
export function trackCall(call: TrackedCall, fn: AnyFunction, self: unknown, args: unknown[]): any {
    const recording = safely(() => startRecording(call, self, args))
    const run = () => fn.apply(self, args)
    if (!recording) return run()
    const { context, onEnd } = recording
    return storage.run(context, () => onEnd ? observe(run, onEnd) : run())
}

function startRecording({ component, method, description, about = {} }: TrackedCall, self: unknown, args: unknown[]) {
    const { flow, level } = getConfig()
    const { requestId, callId: callerId } = storage.getStore() ?? { requestId: newId(), callId: null }
    const componentType = componentTypeOf(component)
    const running: RunningCall = {
        component, componentType, method, callerId, layer: about.layer ?? defaultLayerOf(componentType)
    }
    const context: FlowContext = { requestId, callId: flow ? newId() : null, call: running }
    const resource = flow ? resourceOf(self, about) : undefined
    const event = { ...running, requestId, callId: context.callId, resource }
    const name = `[${component}] [${method}]`
    const startedAt = performance.now()

    if (about.capability) checkCapability(about.capability, component)
    writeFlow(`${name} starts${description ? ` - ${description}` : ''}`, {
        ...event,
        event: FlowEventType.Starts,
        input: flow && args.length > 0 ? safely(() => describeValue(args)) : undefined,
        description,
        capability: about.capability,
        componentDescription: about.description
    })
    if (level === 'debug' || level === 'silly') {
        storage.run(context, () => logger.debug(`${name} is called${args.length > 0 ? ` with ${describe(args)}` : ''}`))
    }
    if (!flow) return { context }

    const onEnd = (end: End) => safely(() => {
        const durationMs = Math.round(performance.now() - startedAt)
        if ('error' in end) {
            const error = describeError(end.error)
            writeFlow(`${name} failed - ${durationMs}ms`, { ...event, event: FlowEventType.Failed, error, durationMs })
        } else {
            const output = safely(() => describeValue(end.value))
            writeFlow(`${name} finished - ${durationMs}ms`,
                { ...event, event: FlowEventType.Finished, output, durationMs })
        }
    })
    return { context, onEnd }
}

function checkCapability(capability: string, component: string): void {
    const names = Object.keys(getConfig().capabilities)
    if (names.length === 0 || names.includes(capability) || warnedCapabilities.has(capability)) return
    warnedCapabilities.add(capability)
    logger.warn(`[flowstory] ${component} has the capability "${capability}", which is not in initFlowStory`)
}

/**
 * Method decorator: records every call of the method
 * @param {string} text a short sentence about what the method does. The older form '[TagService] list' also
 * works; it only gives the name of the component, for classes without the component decorator.
 */
export function loggedMethod(text?: string): MethodDecorator {
    const oldName = text?.match(NAME_IN_BRACKETS)?.[1]
    const description = oldName === undefined ? text : undefined
    return (_target, key, descriptor: PropertyDescriptor) => {
        const original = descriptor.value
        const method = String(key)
        descriptor.value = function (this: unknown, ...args: unknown[]) {
            const about = safely(() => componentOf(this)) ?? {}
            const component = about.name ?? oldName ?? classNameOf(this)
            return trackCall({ component, method, description, about }, original, this, args)
        }
        Object.defineProperty(descriptor.value, 'name', { value: method, configurable: true })
    }
}

function classNameOf(self: any): string {
    return (typeof self === 'function' ? self.name : self?.constructor?.name) || 'Unknown'
}

/**
 * Records every call of a plain function
 * @param {string} name component and function, such as 'OrderService.create'; without a dot, the application is
 * the component
 * @param {Function} fn
 * @returns a function of the same type
 */
export function traced<F extends AnyFunction>(name: string, fn: F): F {
    const dot = name.lastIndexOf('.')
    const method = name.slice(dot + 1)
    return function (this: unknown, ...args: unknown[]) {
        const component = dot > 0 ? name.slice(0, dot) : getConfig().app
        return trackCall({ component, method }, fn, this, args)
    } as F
}

/**
 * Writes a note that belongs to the current call
 * @param {string} message
 */
export function info(message: string): void {
    const { call, callId, requestId } = storage.getStore() ?? {}
    if (!call || !requestId) {
        logger.info(message)
        return
    }
    safely(() => {
        const text = describe(message)
        writeFlow(`[${call.component}] [${call.method}] note - ${text}`,
            { ...call, requestId, callId: callId ?? null, event: FlowEventType.Note, message: text })
    })
}
