import { getConfig } from './config'
import { newId, storage } from './context'
import { describeValue, maskText } from './describe'
import { CALLER_ID_HEADER, CallEnd, describeError, REQUEST_ID_HEADER } from './flow'
import { writeFlow } from './logger'
import { safely } from './safely'
import { FlowEventType } from './types'

/** The part of an axios client that is needed here; the package does not depend on axios */
export interface AxiosLike {
    interceptors: {
        request: { use: (...handlers: any[]) => unknown }
        response: { use: (...handlers: any[]) => unknown }
    }
}

const COMPONENT = 'HttpClient'
const ABSOLUTE_URL = /^([a-z][a-z\d+.-]*:)?\/\//i

const connected = new WeakSet<object>()
/** How to end a running call, by the config of its request */
const running = new WeakMap<object, (end: CallEnd) => void>()

/**
 * Sends the IDs of the running request with every call of an axios client, and records the calls. Connect only
 * clients that call your own applications.
 * @param {AxiosLike} client
 * @returns the same client
 */
export function connectAxios<T extends AxiosLike>(client: T): T {
    if (connected.has(client)) return client
    connected.add(client)
    client.interceptors.request.use((config: any) => {
        safely(() => startCall(config))
        return config
    })
    client.interceptors.response.use((response: any) => {
        safely(() => endCall(response.config, { status: response.status }))
        return response
    }, (error: any) => {
        safely(() => endCall(error?.config, { status: error?.response?.status, error }))
        return Promise.reject(error)
    })
    return client
}

function startCall(config: any): void {
    const context = storage.getStore()
    if (!context) return
    const { flow } = getConfig()
    const { requestId, callId: callerId } = context
    const callId = flow ? newId() : null
    setHeader(config, REQUEST_ID_HEADER, requestId)
    if (callId) setHeader(config, CALLER_ID_HEADER, callId)

    const { target, path } = addressOf(config)
    const method = `${String(config.method ?? 'get').toUpperCase()} ${path}`
    const call = { requestId, callId, callerId, component: COMPONENT, method, target }
    const startedAt = performance.now()
    writeFlow(`[${COMPONENT}] [${method}] starts`, {
        ...call, event: FlowEventType.Starts, input: flow ? inputOf(config) : undefined
    })
    if (!flow) return
    running.set(config, ({ output, error }) => {
        const durationMs = Math.round(performance.now() - startedAt)
        const event = error ? FlowEventType.Failed : FlowEventType.Finished
        writeFlow(`[${COMPONENT}] [${method}] ${event} - ${durationMs}ms`,
            { ...call, event, output, error, durationMs })
    })
}

function endCall(config: any, { status, error }: { status?: number, error?: unknown }): void {
    const end = config && running.get(config)
    if (!end) return
    running.delete(config)
    const statusError = status && status >= 400 ? { name: 'HTTP', message: `status ${status}` } : undefined
    end({ output: status ? { status } : undefined, error: error ? describeError(error) : statusError })
}

function setHeader(config: any, name: string, value: string): void {
    if (typeof config.headers?.set === 'function') config.headers.set(name, value)
    else config.headers = { ...config.headers, [name]: value }
}

function inputOf({ params, data }: any): unknown {
    const input = { ...params && { query: params }, ...data !== undefined && data !== null && { body: data } }
    return Object.keys(input).length > 0 ? describeValue(input) : undefined
}

/** Host and path of a request; the query is left out, as for incoming requests */
function addressOf({ url = '', baseURL }: any): { target?: string, path: string } {
    const full = baseURL && !ABSOLUTE_URL.test(url)
        ? `${String(baseURL).replace(/\/+$/, '')}/${String(url).replace(/^\/+/, '')}` : String(url)
    try {
        const { host, pathname } = new URL(full)
        return { target: host, path: maskText(pathname) }
    } catch {
        return { path: maskText(full.split('?')[0]) }
    }
}
