import { IncomingMessage, ServerResponse } from 'http'
import { Stream } from 'stream'
import { getConfig } from './config'

const REDACTED = '[REDACTED]'
const UNREADABLE = '[Unreadable]'
const SENSITIVE_KEYS = ['password', 'secret', 'token', 'authorization', 'cookie', 'apikey']

/** Text far behind the limit is never shown; this much more is read so that a token at the limit is seen whole */
const MASK_MARGIN = 16_384

const BEARER = /\bBearer\s+[^\s"',;]+/gi
/** Words joined by dots, which a JWT is too. These patterns read a text only once, however it is made. */
const DOTTED_WORDS = /(?<![\w-])[\w-]+(?:\.[\w-]*)+/g
const JWT_START = /\beyJ[\w-]+\./
const URL_LOGIN = /:\/\/[^\s/?#]*@/g
const QUERY_PARAMETER = /([?&])([^=?&#\s]+)=([^&#\s"']*)/g

const simplify = (key: string) => key.toLowerCase().replace(/[-_]/g, '')

function isSensitive(key: string): boolean {
    const simple = simplify(key)
    return SENSITIVE_KEYS.some(word => simple.includes(word))
        || getConfig().maskKeys.some(word => simple.includes(simplify(word)))
}

function maskJwt(words: string): string {
    const start = words.slice(0, words.lastIndexOf('.') + 1).search(JWT_START)
    return start < 0 ? words : words.slice(0, start) + REDACTED
}

/**
 * Hides Bearer values, JWTs, logins and sensitive query parameters inside a text
 * @param {string} text
 * @returns {string}
 */
export function maskText(text: string): string {
    return text
        .replace(BEARER, REDACTED)
        .replace(DOTTED_WORDS, maskJwt)
        .replace(URL_LOGIN, `://${REDACTED}@`)
        .replace(QUERY_PARAMETER, (all, sign, key) => isSensitive(key) ? `${sign}${key}=${REDACTED}` : all)
}

/** Walks through a value once: masks it, and stops as soon as enough characters are collected */
class Describer {
    private collected = 0
    private readonly parents: object[] = []

    constructor(private readonly maxLength: number) { }

    describe(value: unknown): unknown {
        switch (typeof value) {
            case 'string': return this.text(value)
            case 'undefined': return undefined
            case 'function': return this.count(`[Function ${value.name || 'anonymous'}]`)
            case 'bigint':
            case 'symbol': return this.count(String(value))
            case 'object': return value === null ? this.count(null) : this.object(value)
            default: return this.count(value)
        }
    }

    private isFull(): boolean {
        return this.maxLength > 0 && this.collected > this.maxLength
    }

    /** Counts never more characters than the JSON will have, so the kept part is always the real beginning */
    private count<T>(value: T): T {
        this.collected += String(value).length
        return value
    }

    private text(value: string): string {
        const read = this.maxLength > 0 ? value.slice(0, this.maxLength + MASK_MARGIN) : value
        return this.count(maskText(read))
    }

    private object(value: object): unknown {
        if (this.parents.includes(value)) return this.count('[Circular]')
        this.parents.push(value)
        try {
            return this.summary(value) ?? this.content(value)
        } catch {
            return this.count(UNREADABLE)
        } finally {
            this.parents.pop()
        }
    }

    private summary(value: any): unknown {
        if (value instanceof ServerResponse) return this.count('[Response]')
        if (value instanceof IncomingMessage) {
            const { method, url, params, query, body } = value as any
            return this.properties({ method, url, params, query, body })
        }
        if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
            return this.count(`[Buffer ${value.byteLength} bytes]`)
        }
        if (value instanceof Stream) return this.count('[Stream]')
        if (value instanceof Promise) return this.count('[Promise]')
        if (typeof value.then === 'function') return this.count('[Thenable]')
        if (value instanceof Error) return this.properties({ name: value.name, message: value.message })
        if (value instanceof Date) return this.count(isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString())
        return undefined
    }

    private content(value: any): unknown {
        if (value instanceof Map) return this.entries(value)
        if (value instanceof Set || Array.isArray(value)) return this.items(value)
        if (typeof value.toJSON === 'function') {
            const json = value.toJSON()
            const isPlain = typeof json === 'object' && json !== null && !Array.isArray(json) && json !== value
            return isPlain ? this.properties(json) : json === value ? this.properties(value) : this.describe(json)
        }
        return this.properties(value)
    }

    private items(values: Iterable<unknown>): unknown[] {
        const result: unknown[] = []
        for (const value of values) {
            if (this.isFull()) break
            this.collected++
            result.push(this.describe(value))
        }
        return result
    }

    private entries(map: Map<unknown, unknown>): unknown[] {
        const result: unknown[] = []
        for (const [key, value] of map) {
            if (this.isFull()) break
            this.collected++
            const isHidden = typeof key === 'string' && isSensitive(key)
            result.push([this.describe(key), isHidden ? this.count(REDACTED) : this.describe(value)])
        }
        return result
    }

    private properties(value: any): Record<string, unknown> {
        const result: Record<string, unknown> = {}
        for (const key of Object.keys(value)) {
            if (this.isFull()) break
            const property = this.property(value, key)
            if (property === undefined) continue
            this.count(key)
            result[key] = property
        }
        return result
    }

    private property(value: any, key: string): unknown {
        try {
            const property = value[key]
            if (property === undefined) return undefined
            return isSensitive(key) ? this.count(REDACTED) : this.describe(property)
        } catch {
            return this.count(UNREADABLE)
        }
    }
}

/**
 * Turns any value into something that fits into JSON: masked, without circular references and not longer
 * than the text limit. It never throws, and never runs a query or a promise.
 * @param {unknown} value
 * @returns the value, or the beginning of its JSON ending in "..." when it is too long
 */
export function describeValue(value: unknown): unknown {
    const { maxLength } = getConfig()
    const described = new Describer(maxLength).describe(value)
    if (maxLength === 0 || described === undefined) return described
    const text = typeof described === 'string' ? described : JSON.stringify(described)
    return text.length > maxLength ? text.slice(0, maxLength) + '...' : described
}

/**
 * The same as describeValue, as text for a log message
 * @param {unknown} value
 * @returns {string}
 */
export function describe(value: unknown): string {
    const described = describeValue(value)
    return typeof described === 'string' ? described : String(JSON.stringify(described))
}
