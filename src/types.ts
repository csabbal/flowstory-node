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

/** What kind of component a call belongs to */
export type ComponentType = 'http' | 'message' | 'controller' | 'service' | 'repository' | 'client' | 'other'

/** The layers of an application, from the outside in */
export enum FlowLayer {
    Interface = 'interface',
    Application = 'application',
    Domain = 'domain',
    Infrastructure = 'infrastructure',
    Unknown = 'unknown'
}

/** What a line of the log says about a call; the same words are in the readable text */
export enum FlowEventType {
    Starts = 'starts',
    Finished = 'finished',
    Failed = 'failed',
    Note = 'note'
}

/** Something a component reads or writes, e.g. kind 'database', name 'shop', table 'orders' */
export interface Resource {
    kind: string
    name: string | null
    table?: string
}

/** The request and the call that are running now */
export interface FlowContext {
    requestId: string
    callId: string | null
    call?: RunningCall
}

/** What a note needs to know about the call it belongs to */
export interface RunningCall {
    component: string
    componentType: ComponentType
    layer: FlowLayer
    method: string
    callerId: string | null
}

/** Data of an access line when the flow is off */
export interface AccessData {
    v: 1
    initId: string
    event?: undefined
}

/** Data of the line an application writes at its start */
export interface AppData {
    v: 1
    app: string
    description?: string
    version?: string
    capabilities?: Record<string, string>
    event?: undefined
}

/** Data of a line about a call when the flow is on */
export interface FlowEvent {
    v: 1
    /** Only on access lines */
    initId?: string
    event: FlowEventType
    app: string
    requestId: string
    callId: string | null
    /** The call that called this one, null for the first one */
    callerId: string | null
    /** Counts all events of a process */
    seq: number
    component: string
    componentType: ComponentType
    layer: FlowLayer
    method: string
    /** The host, on calls to another application */
    target?: string
    resource?: Resource
    input?: unknown
    output?: unknown
    error?: { name: string, message: string }
    durationMs?: number
    /** The text of a note */
    message?: string
    /** What the method does; this and the next two are only on starts */
    description?: string
    capability?: string
    componentDescription?: string
}

/** What is needed to write an event; the rest is added by the log */
export type NewFlowEvent = Omit<FlowEvent, 'v' | 'app' | 'seq' | 'componentType' | 'layer'>
    & { layer?: FlowLayer, componentType?: ComponentType }

/** A database, folder or other resource the application has opened */
export interface InitializedResource {
    app: string
    kind: string
    name: string
    status: 'starting' | 'ready' | 'failed'
    startedAt: string
    durationMs: number | null
}

/** One entry of the log; a stack trace belongs to its entry */
export interface LogEntry {
    ts: string
    level: string
    requestId: string
    /** The readable text, without the data */
    message: string
    data?: FlowEvent | AccessData | AppData
}

/** One row of the list of requests */
export interface RequestSummary {
    requestId: string
    /** For example 'POST /api/order' or 'KAFKA image.uploaded' */
    title: string
    startedAt: string
    durationMs: number | null
    status: 'ok' | 'error' | 'unfinished'
    /** null for a request from outside; left out when the flow was off */
    callerId?: string | null
}
