/** The levels of the log, from the most important to the most detailed */
export type LogLevel = 'error' | 'warn' | 'info' | 'http' | 'verbose' | 'debug' | 'silly'

/** What an application gives to initFlowStory; only the name is required */
export interface FlowStoryOptions {
    app: string
    logDir?: string
    level?: LogLevel
    flow?: boolean
    maxLength?: number
    maskKeys?: string[]
    console?: boolean
    description?: string
    version?: string
    capabilities?: Record<string, string>
}

/** The settings in use, after options, environment and defaults are put together */
export interface FlowStoryConfig extends Required<FlowStoryOptions> {
    initialized: boolean
}
