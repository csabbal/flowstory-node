import { AsyncLocalStorage } from 'async_hooks'
import { randomBytes } from 'crypto'
import { FlowContext } from './types'

/** Holds the running request and call through asynchronous code */
export const storage = new AsyncLocalStorage<FlowContext>()

/**
 * Creates an ID for a request or a call
 * @returns {string} 12 lower-case hex characters
 */
export function newId(): string {
    return randomBytes(6).toString('hex')
}

/** Belongs to this start of the application; its init log and its requests carry it */
export const initId = `init-${newId()}`
