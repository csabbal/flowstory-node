import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { closeFlowStory, initFlowStory } from './logger'
import { FlowEvent, FlowStoryOptions } from './types'

/** Starts the package with a fresh log folder and no console output */
export function startLog(options: Partial<FlowStoryOptions> = {}): string {
    const logDir = mkdtempSync(join(tmpdir(), 'flowstory-'))
    initFlowStory({ app: 'shop-api', console: false, level: 'info', flow: false, logDir, ...options })
    return logDir
}

/** The lines of the main log (or of the log with another start of its name), without those of the app start */
export async function readLines(logDir: string, prefix = 'info-', withAppLine = false): Promise<string[]> {
    await closeFlowStory()
    if (!existsSync(logDir)) return []
    return readdirSync(logDir)
        .filter(name => name.startsWith(prefix))
        .flatMap(name => readFileSync(join(logDir, name), 'utf8').split('\n'))
        .filter(line => line !== '' && (withAppLine || !line.includes(': [app] [')))
}

/** The line without time, level and ID */
export const textOf = (line: string) => line.replace(/^\S+ \S+ \(\S+\): /, '').split(' | data=')[0]

/** The data part of a line */
export const dataOf = (line: string) => {
    const at = line.indexOf(' | data=')
    return at < 0 ? undefined : JSON.parse(line.slice(at + ' | data='.length))
}

/** The events of the main log */
export async function readEvents(logDir: string): Promise<FlowEvent[]> {
    return (await readLines(logDir)).map(dataOf).filter(data => data?.event)
}
