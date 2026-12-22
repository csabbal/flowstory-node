import { storage } from './context'
import { CALLER_ID_HEADER, describeError, openFlow, REQUEST_ID_HEADER } from './flow'
import { observe } from './observe'

/** Where a flow comes from; the headers are those that flowHeaders gave to the sender */
export interface FlowStart {
    type: string
    name: string
    headers?: Record<string, unknown>
}

/**
 * Runs a function in a flow of its own: for messages (Kafka, Socket.IO) and timed jobs
 * @param {FlowStart} start for example { type: 'kafka', name: topic, headers: message.headers }
 * @param {Function} fn
 * @returns the result of the function, unchanged
 */
export function startFlow<T>({ type, name, headers }: FlowStart, fn: () => T): T {
    const component = type.toUpperCase().replace(/\s+/g, '_')
    const method = name.replace(/\s*[\r\n]+\s*/g, ' ')
    const flow = openFlow({ headers, component, componentType: 'message', method })
    return storage.run(flow.context, () => {
        flow.start(`--> ${component} ${method}`)
        return observe(fn, end => {
            const error = 'error' in end ? describeError(end.error) : undefined
            flow.end(`<-- ${component} ${method} ${error ? 'error' : 'ok'}`, { error })
        })
    })
}

/**
 * The IDs of the running request and call, to be sent with a message
 * @returns headers for the message, empty outside a flow
 */
export function flowHeaders(): Record<string, string> {
    const context = storage.getStore()
    if (!context) return {}
    const { requestId, callId } = context
    return { [REQUEST_ID_HEADER]: requestId, ...callId && { [CALLER_ID_HEADER]: callId } }
}
