import { join } from 'path'
import { createLogger, format, Logger, transports } from 'winston'
import DailyRotateFile from 'winston-daily-rotate-file'
import { getConfig, resolveConfig, setConfig } from './config'
import { initId, storage } from './context'
import { describe, maskText } from './describe'
import {
    AccessData, AppData, ComponentType, FlowEvent, FlowLayer, FlowStoryConfig, FlowStoryOptions, NewFlowEvent
} from './types'

/** Separates the readable text of a line from its data */
export const DATA_MARK = ' | data='

const DATA_MARK_IN_TEXT = / \| data=/g
const LINE_START_IN_TEXT = /\n(?=\d{4}-\d\d-\d\dT)/g

const LAYERS: Record<ComponentType, FlowLayer> = {
    http: FlowLayer.Interface,
    message: FlowLayer.Interface,
    controller: FlowLayer.Application,
    service: FlowLayer.Domain,
    repository: FlowLayer.Infrastructure,
    client: FlowLayer.Infrastructure,
    other: FlowLayer.Unknown
}

interface OpenLog {
    winston: Logger
    files: DailyRotateFile[]
}

let opened: OpenLog | undefined
let fallback: Logger | undefined
let seq = 0

const line = format.printf(({ timestamp, level, message, requestId }) =>
    `${timestamp} ${level} (${requestId}): ${message}`)

/**
 * Tells on the console that logging failed, because the log itself can not
 * @param {Error} error
 */
export function reportProblem(error: Error): void {
    console.error(`[flowstory] the log can not be written: ${error.message}`)
}

function openFile(level: string, logDir: string): DailyRotateFile | undefined {
    try {
        const file = new DailyRotateFile({
            level,
            filename: join(logDir, `${level}-%DATE%.log`),
            datePattern: 'YYYYMMDD',
            zippedArchive: true,
            maxFiles: '30d',
            maxSize: '200m',
            auditFile: join(logDir, `.audit-${level}.json`),
            format: line
        })
        file.on('error', reportProblem)
        const { logStream } = file as unknown as { logStream?: NodeJS.EventEmitter }
        logStream?.on('error', reportProblem)
        return file
    } catch (error) {
        reportProblem(error as Error)
        return undefined
    }
}

function openLog({ level, logDir, console: withConsole }: FlowStoryConfig): OpenLog {
    const files = [...new Set([level, 'error'])]
        .map(name => openFile(name, logDir))
        .filter(file => file !== undefined)
    const winston = createLogger({ level, transports: [consoleTransport(!withConsole), ...files] })
    winston.on('error', reportProblem)
    return { winston, files }
}

function consoleTransport(silent: boolean) {
    return new transports.Console({ silent, format: format.combine(format.colorize(), line) })
}

/** The open log, or only the console before initFlowStory and after closeFlowStory */
function currentLog(): Logger {
    if (opened) return opened.winston
    const { level, console: withConsole } = getConfig()
    fallback ??= createLogger({ transports: [consoleTransport(false)] })
    fallback.level = level
    fallback.silent = !withConsole
    return fallback
}

/** The only place that writes a line. A problem with the log must never reach the application. */
function writeLine(level: string, requestId: string, text: string, data?: object): void {
    try {
        const safeText = maskText(text).replace(DATA_MARK_IN_TEXT, ' | data =').replace(LINE_START_IN_TEXT, '\n ')
        const message = data ? safeText + DATA_MARK + JSON.stringify(data) : safeText
        currentLog().log({ level, message, requestId, timestamp: new Date().toISOString() })
    } catch (error) {
        reportProblem(error as Error)
    }
}

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ')

function writeMessage(level: string, message: unknown): void {
    const text = typeof message === 'string' ? message
        : message instanceof Error ? message.stack ?? String(message)
            : describe(message)
    writeLine(level, storage.getStore()?.requestId ?? '-', text)
}

/** The log of the application: texts, errors and objects, with the request ID added and secrets masked */
export const logger: Record<'error' | 'warn' | 'info' | 'debug', (message: unknown) => void> = {
    error: message => writeMessage('error', message),
    warn: message => writeMessage('warn', message),
    info: message => writeMessage('info', message),
    debug: message => writeMessage('debug', message)
}

/**
 * Finds the type of a component from the end of its name
 * @param {string} component
 * @returns {ComponentType}
 */
export function componentTypeOf(component: string): ComponentType {
    if (component === 'HTTP') return 'http'
    const [type] = component.toLowerCase().match(/(controller|service|repository|client)$/) ?? ['other']
    return type as ComponentType
}

/**
 * The layer of a component that does not say where it belongs
 * @param {ComponentType} type
 * @returns {FlowLayer}
 */
export function defaultLayerOf(type: ComponentType): FlowLayer {
    return LAYERS[type]
}

/**
 * Writes a line about a call. The data is added when the flow is on; an access line always has the init ID.
 * @param {string} text the readable part
 * @param {NewFlowEvent} event its values must already be masked and cut
 */
export function writeFlow(text: string, event: NewFlowEvent): void {
    writeLine('info', event.requestId, oneLine(text), dataOf(event))
}

function dataOf(event: NewFlowEvent): FlowEvent | AccessData | undefined {
    const { flow, app } = getConfig()
    if (!flow) return event.initId ? { v: 1, initId: event.initId } : undefined
    const componentType = event.componentType ?? componentTypeOf(event.component)
    return { v: 1, app, seq: ++seq, ...event, componentType, layer: event.layer ?? defaultLayerOf(componentType) }
}

/**
 * Writes a line of the init log: it belongs to this start of the application, not to a request
 * @param {string} text
 * @param {AppData} data only on the line of the application itself
 */
export function writeInit(text: string, data?: AppData): void {
    writeLine('info', initId, oneLine(text), data)
}

/**
 * Starts the log. Call it once at the start of the application, after its environment is loaded.
 * @param {FlowStoryOptions} options only the name of the application is required
 */
export function initFlowStory(options: FlowStoryOptions): void {
    void closeFlowStory()
    const { config, warnings } = resolveConfig(options, process.env)
    setConfig(config)
    opened = openLog(config)
    writeAppLine(config)
    warnings.forEach(warning => logger.warn(`[flowstory] ${warning}`))
}

function writeAppLine({ app, description, version, capabilities }: FlowStoryConfig): void {
    writeInit(`[app] [${app}] starts${description && ` - ${description}`}`, {
        v: 1,
        app,
        ...description && { description },
        ...version && { version },
        ...Object.keys(capabilities).length > 0 && { capabilities }
    })
}

/**
 * Closes the log files, for example before the application stops. Later lines go only to the console.
 * @returns a promise that resolves when all lines are on disk
 */
export async function closeFlowStory(): Promise<void> {
    if (!opened) return
    const { winston, files } = opened
    opened = undefined
    const written = files.map(file => new Promise<void>(resolve => file.once('finish', () => resolve())))
    winston.close()
    await Promise.all(written)
}
