import { FlowStoryConfig, FlowStoryOptions, LogLevel } from './types'

const LEVELS: LogLevel[] = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly']
const DEFAULT_LEVEL: LogLevel = 'info'
const DEFAULT_MAX_LENGTH = 300

let current: FlowStoryConfig | undefined

/**
 * Puts the settings together: option first, then environment, then default
 * @param {FlowStoryOptions} options
 * @param {NodeJS.ProcessEnv} env
 * @returns the settings and a warning for everything that looks wrong
 */
export function resolveConfig(
    options: FlowStoryOptions, env: NodeJS.ProcessEnv
): { config: FlowStoryConfig, warnings: string[] } {
    const warnings: string[] = []

    let level = options.level ?? ((env.LOG_LEVEL || DEFAULT_LEVEL) as LogLevel)
    if (!LEVELS.includes(level)) {
        warnings.push(`unknown log level "${level}", "${DEFAULT_LEVEL}" is used`)
        level = DEFAULT_LEVEL
    }

    let maxLength = options.maxLength ?? Number(env.FLOWSTORY_MAX_LENGTH || DEFAULT_MAX_LENGTH)
    if (!Number.isInteger(maxLength) || maxLength < 0) {
        warnings.push(`the maximum length must be 0 or a positive whole number, ${DEFAULT_MAX_LENGTH} is used`)
        maxLength = DEFAULT_MAX_LENGTH
    }

    const flow = options.flow ?? env.FLOWSTORY_ENABLED === 'true'
    if (flow && env.NODE_ENV === 'production') {
        warnings.push('the flow is on in production: the log contains inputs and outputs of methods')
    }
    if (flow && LEVELS.indexOf(level) < LEVELS.indexOf('info')) {
        warnings.push(`the flow is on, but nothing is recorded at level "${level}"; it needs at least "info"`)
    }

    const config: FlowStoryConfig = {
        app: options.app,
        logDir: options.logDir ?? './logs',
        level,
        flow,
        maxLength,
        maskKeys: options.maskKeys ?? [],
        console: options.console ?? true,
        description: options.description ?? '',
        version: options.version ?? '',
        capabilities: options.capabilities ?? {},
        initialized: true
    }
    return { config, warnings }
}

/**
 * The settings in use. Before setConfig these are the defaults and the current environment.
 * @returns {FlowStoryConfig}
 */
export function getConfig(): FlowStoryConfig {
    return current ?? { ...resolveConfig({ app: 'app' }, process.env).config, initialized: false }
}

/**
 * Sets the settings in use
 * @param {FlowStoryConfig | undefined} config undefined goes back to the state before the first call
 */
export function setConfig(config: FlowStoryConfig | undefined): void {
    current = config
}
