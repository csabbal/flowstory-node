import { getConfig } from './config'
import { initId, newId } from './context'
import { describe, maskText } from './describe'
import { defaultLayerOf, writeFlow } from './logger'
import { ComponentType, FlowContext, FlowEventType } from './types'

export const REQUEST_ID_HEADER = 'FlowStory-Request-Id'
export const CALLER_ID_HEADER = 'FlowStory-Caller-Id'

/** IDs come from outside: only harmless characters, and never the ID of an init log */
const VALID_ID = /^(?!init-)[\w.-]{1,64}$/

/** The first call of a flow: a request, a message or a job */
interface FirstCall {
    headers: Record<string, unknown> | null | undefined
    component: string
    componentType: ComponentType
    method: string
}

/** What is known when a call ends */
export interface CallEnd {
    output?: unknown
    error?: { name: string, message: string }
}

function readId(headers: FirstCall['headers'], name: string): string | undefined {
    const key = Object.keys(headers ?? {}).find(header => header.toLowerCase() === name.toLowerCase())
    const value = key && headers?.[key]
    const first = Array.isArray(value) ? value[0] : value
    const id = Buffer.isBuffer(first) ? first.toString() : first
    return typeof id === 'string' && VALID_ID.test(id) ? id : undefined
}

/**
 * Opens a flow: takes over its IDs or creates them, and writes its first and last line
 * @param {FirstCall} call
 */
export function openFlow({ headers, component, componentType, method: name }: FirstCall) {
    const method = maskText(name)
    const requestId = readId(headers, REQUEST_ID_HEADER) ?? newId()
    const callerId = readId(headers, CALLER_ID_HEADER) ?? null
    const callId = newId()
    const startedAt = performance.now()
    const call = { requestId, callId, callerId, component, componentType, method }
    const context: FlowContext = {
        requestId,
        callId: getConfig().flow ? callId : null,
        call: { component, componentType, method, callerId, layer: defaultLayerOf(componentType) }
    }
    return {
        context,
        start: (text: string, input?: unknown) =>
            writeFlow(text, { ...call, event: FlowEventType.Starts, initId, input }),
        end: (text: string, { output, error }: CallEnd) => {
            const durationMs = Math.round(performance.now() - startedAt)
            const event = error ? FlowEventType.Failed : FlowEventType.Finished
            writeFlow(`${text} - ${durationMs}ms`, { ...call, event, output, error, durationMs })
        }
    }
}

/**
 * Name and message of anything that was thrown, masked and cut
 * @param {unknown} error
 */
export function describeError(error: unknown): { name: string, message: string } {
    try {
        if (error instanceof Error) return { name: String(error.name), message: describe(String(error.message)) }
    } catch { /* an unreadable error is described like any other value */ }
    return { name: 'Error', message: describe(error) }
}
