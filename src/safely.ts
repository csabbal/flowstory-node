import { reportProblem } from './logger'

/**
 * Runs a step of the logging. If it fails, the problem goes to the console and the application goes on.
 * @param {Function} step
 * @returns the result of the step, or undefined when it failed
 */
export function safely<T>(step: () => T): T | undefined {
    try {
        return step()
    } catch (error) {
        reportProblem(error as Error)
        return undefined
    }
}
