import { createReadStream, promises as fs } from 'fs'
import { join } from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { createGunzip } from 'zlib'
import { getConfig } from './config'
import { DATA_MARK, logger } from './logger'
import { LogEntry, RequestSummary } from './types'

interface LogDirOption {
    /** Default: the folder of initFlowStory */
    logDir?: string
}

const FILE_NAME = /^([a-z]+)-(\d{8})\.log(?:\.(\d+))?(\.gz)?$/
const COLOURS = /\x1b\[\d*m/g
const ENTRY = /^(\d{4}-\d\d-\d\dT\S+) (\w+) \(([^)]*)\): (.*)$/s
const FLOW_START = /^--> (?!\S+ body:)(\S+ .+)$/s
const FLOW_END = /^<-- (.+) (\d{3}|ok|error|aborted) - (\d+)ms$/s

type Visitor = (entry: LogEntry) => void

/** The log files in the order they were written. The error log only repeats lines of the other one. */
async function findFiles(logDir: string, since?: Date): Promise<string[]> {
    const names = await fs.readdir(logDir).catch((): string[] => [])
    const files = names
        .map(name => ({ name, parts: FILE_NAME.exec(name) }))
        .filter(({ name, parts }) => parts && !(parts[4] && names.includes(name.slice(0, -'.gz'.length))))
        .map(({ name, parts }) => ({ name, level: parts![1], date: parts![2], part: Number(parts![3] ?? 0) }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.part - b.part)
    const main = files.filter(({ level }) => level !== 'error')
    const paths = (main.length > 0 ? main : files).map(({ name }) => join(logDir, name))
    if (!since) return paths
    const changed = await Promise.all(paths.map(path => fs.stat(path).then(({ mtime }) => mtime >= since, () => true)))
    return paths.filter((_path, index) => changed[index])
}

/** Goes through the complete lines of a file; what comes after the last line end is still being written */
async function readLines(path: string, onLine: (line: string) => void): Promise<void> {
    const split = async (source: AsyncIterable<string>) => {
        let rest: string[] = []
        for await (const chunk of source) {
            const lines = chunk.split('\n')
            if (lines.length > 1) {
                onLine(rest.join('') + lines[0])
                lines.slice(1, -1).forEach(onLine)
                rest = []
            }
            rest.push(lines[lines.length - 1])
        }
    }
    const file = createReadStream(path)
    if (path.endsWith('.gz')) await pipeline(file, createGunzip().setEncoding('utf8'), split)
    else await pipeline(file.setEncoding('utf8') as Readable, split)
}

/** The data is the only part that is JSON up to the end of the line; user text can look similar */
function splitData(text: string): Pick<LogEntry, 'message' | 'data'> {
    for (let at = text.indexOf(DATA_MARK); at >= 0; at = text.indexOf(DATA_MARK, at + 1)) {
        try {
            const data = JSON.parse(text.slice(at + DATA_MARK.length))
            if (data?.v === 1) return { message: text.slice(0, at), data }
        } catch { /* not the data */ }
    }
    return { message: text }
}

/** Gives every entry whose ID is wanted to the visitor; only one entry is in memory at a time */
async function readEntries(files: string[], isWanted: (id: string, text: string) => boolean, visit: Visitor) {
    for (const path of files) {
        let entry: LogEntry | undefined
        const finish = () => {
            if (entry) visit({ ...entry, ...splitData(entry.message) })
            entry = undefined
        }
        try {
            await readLines(path, line => {
                const text = line.replace(COLOURS, '').replace(/\r$/, '')
                const parts = ENTRY.exec(text)
                if (!parts) {
                    if (entry) entry.message += `\n${text}`
                    return
                }
                finish()
                const [, ts, level, requestId, message] = parts
                if (isWanted(requestId, message)) entry = { ts, level, requestId, message }
            })
        } catch (error) {
            logger.warn(`[flowstory] ${path} can not be read: ${(error as Error).message}`)
        }
        finish()
    }
}

const byTime = (a: LogEntry, b: LogEntry) => a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0

/**
 * All log entries of one request
 * @param {string} requestId
 * @param {LogDirOption} options
 * @returns the entries in the order of time
 */
export async function getRequestLog(
    requestId: string, { logDir = getConfig().logDir }: LogDirOption = {}
): Promise<LogEntry[]> {
    const entries: LogEntry[] = []
    await readEntries(await findFiles(logDir), id => id === requestId, entry => entries.push(entry))
    return entries.sort(byTime)
}

/**
 * All log entries of many requests, found by going through the files once
 * @param {Iterable<string>} requestIds
 * @param options since: leaves out the files that were not changed since then
 * @returns the entries of each request in the order of time; a request without entries is not in it
 */
export async function getRequestLogs(
    requestIds: Iterable<string>, { since, logDir = getConfig().logDir }: LogDirOption & { since?: Date } = {}
): Promise<Map<string, LogEntry[]>> {
    const wanted = new Set(requestIds)
    const found = new Map<string, LogEntry[]>()
    if (wanted.size === 0) return found
    await readEntries(await findFiles(logDir, since), id => wanted.has(id), entry => {
        const entries = found.get(entry.requestId)
        if (entries) entries.push(entry)
        else found.set(entry.requestId, [entry])
    })
    found.forEach(entries => entries.sort(byTime))
    return found
}

/** A request while its lines are read */
interface FoundRequest extends RequestSummary {
    /** Method and URL as in the line, to find the end that belongs to the start */
    text: string
    callId?: string | null
}

function findStart({ message, requestId, ts, data }: LogEntry): FoundRequest | undefined {
    const text = FLOW_START.exec(message)?.[1]
        ?? (data && 'initId' in data ? message.replace(/^--> /, '') : undefined)
    if (text === undefined) return undefined
    return {
        requestId, title: text.replace(/^(\S+ \/[^?]*)\?.*$/s, '$1'), startedAt: ts, durationMs: null,
        status: 'unfinished', text, ...data?.event && { callerId: data.callerId, callId: data.callId }
    }
}

function addEnd(requests: FoundRequest[], { message, data }: LogEntry): void {
    const [, text, result, duration] = FLOW_END.exec(message) ?? []
    if (!result) return
    const request = requests.find(({ status, callId, text: started }) => status === 'unfinished'
        && (callId && data?.event ? callId === data.callId : started === text))
    if (!request) return
    request.status = result === 'ok' || Number(result) < 400 ? 'ok' : 'error'
    request.durationMs = Number(duration)
}

/** The most recent request; one that came from outside comes before those from other applications */
function choose(requests: FoundRequest[]): RequestSummary | undefined {
    const outside = requests.filter(({ callerId }) => callerId === null)
    const [first, ...others] = outside.length > 0 ? outside : requests
    if (!first) return undefined
    const { requestId, title, startedAt, durationMs, status, callerId } =
        others.reduce((latest, request) => request.startedAt >= latest.startedAt ? request : latest, first)
    return { requestId, title, startedAt, durationMs, status, ...callerId !== undefined && { callerId } }
}

/**
 * The requests, messages and jobs in the log, newest first; one row for each request ID
 * @param options since: only those that started then or later
 */
export async function listRequests(
    { since, logDir = getConfig().logDir }: LogDirOption & { since?: Date } = {}
): Promise<RequestSummary[]> {
    const found = new Map<string, FoundRequest[]>()
    const isWanted = (id: string, text: string) => id !== '-' && !id.startsWith('init-') && /^(-->|<--) /.test(text)
    await readEntries(await findFiles(logDir, since), isWanted, entry => {
        const requests = found.get(entry.requestId) ?? []
        const start = findStart(entry)
        if (start) found.set(entry.requestId, [...requests, start])
        else addEnd(requests, entry)
    })
    const from = since?.toISOString() ?? ''
    return [...found.values()].reverse()
        .map(requests => choose(requests.filter(({ startedAt }) => startedAt >= from)))
        .filter(request => request !== undefined)
        .sort((a, b) => a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0)
}

/**
 * What the application logged at the start that handled a request: about itself and the resources it opened
 * @param {string} requestId if it was used more than once, the most recent request counts
 * @param {LogDirOption} options
 * @returns the entries in the order of time, empty when nothing is found
 */
export async function getInitLog(
    requestId: string, { logDir = getConfig().logDir }: LogDirOption = {}
): Promise<LogEntry[]> {
    const starts: LogEntry[] = []
    let latest: { ts: string, initId: string } | undefined
    await readEntries(await findFiles(logDir), id => id === requestId || id.startsWith('init-'), entry => {
        const { ts, data } = entry
        if (entry.requestId.startsWith('init-')) starts.push(entry)
        else if (data && 'initId' in data && data.initId && (!latest || ts >= latest.ts)) {
            latest = { ts, initId: data.initId }
        }
    })
    return starts.filter(entry => entry.requestId === latest?.initId).sort(byTime)
}
