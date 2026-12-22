import { AsyncResource } from 'async_hooks'
import { storage } from './context'
import { describe, describeValue } from './describe'
import { openFlow, REQUEST_ID_HEADER } from './flow'
import { logger } from './logger'

const hasContent = (value: any) => value !== undefined && value !== null
    && (typeof value !== 'object' || Object.keys(value).length > 0)

function inputOf({ query, body }: any): unknown {
    const input = { ...hasContent(query) && { query }, ...hasContent(body) && { body } }
    return hasContent(input) ? describeValue(input) : undefined
}

/**
 * Express middleware: gives every request an ID, and logs when it arrives and how it ends. Use it after the
 * middleware that reads the body, and before the routes.
 */
export function flowStoryMiddleware(req: any, res: any, next: (error?: any) => void): void {
    const { method, body } = req
    const url: string = req.originalUrl ?? req.url
    const flow = openFlow({
        headers: req.headers, component: 'HTTP', componentType: 'http', method: `${method} ${url.split('?')[0]}`
    })

    storage.run(flow.context, () => {
        if (!res.headersSent) res.setHeader(REQUEST_ID_HEADER, flow.context.requestId)
        flow.start(`--> ${method} ${url}`, inputOf(req))
        if (hasContent(body)) logBody(method, body)
        res.once('close', () => {
            const { statusCode: status, writableFinished } = res
            if (!writableFinished) {
                flow.end(`<-- ${method} ${url} aborted`, { error: { name: 'HTTP', message: 'connection closed' } })
                return
            }
            flow.end(`<-- ${method} ${url} ${status}`, {
                output: { status },
                error: status >= 400 ? { name: 'HTTP', message: `status ${status}` } : undefined
            })
        })
        next()
    })
}

function logBody(method: string, body: unknown): void {
    logger.info(`--> ${method} body: ${describe(body)}`)
}

/**
 * Wraps middleware that loses the running request, such as multer
 * @param {Function} middleware
 * @returns the same middleware, after which the request is still known
 */
export function keepContext<M extends (req: any, res: any, next: any) => any>(middleware: M): M {
    return ((req: any, res: any, next: any) => middleware(req, res, AsyncResource.bind(next))) as M
}
