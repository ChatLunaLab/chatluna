/** @module computer/backends/boxd */

import { createHash, randomUUID } from 'crypto'
import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'
import type { Boxd } from '@boxd-sh/sdk'
import micromatch from 'micromatch'
import mimeTypes from 'mime-types'
import { Context } from 'koishi'
import { logger } from '../..'
import {
    buildHashCommand,
    buildPosixBackgroundCommand,
    quoteShell,
    readHashCommandOutput
} from './types'
import { BoxdBackendConfig, ComputerCapability } from '../../types'
import { getErrorMessage } from '../../utils/shell'
import {
    ComputerSessionApi,
    DesktopAction,
    DesktopInfo,
    ExecuteOptions,
    ExecuteResult,
    FileContent,
    ScreenshotResult,
    StreamHandle,
    TerminalHandle,
    TerminalOptions
} from '../types'
import { replaceFileContent } from '../file_changes'

export class BoxdComputerSession implements ComputerSessionApi {
    readonly backend = 'boxd' as const
    readonly sessionId: string
    readonly capabilities: ComputerCapability[] = [
        'file_read',
        'file_write',
        'file_edit',
        'file_publish',
        'grep',
        'glob',
        'bash',
        'terminal_pty'
    ]

    private _connected = false
    private _connecting?: Promise<void>
    private _client?: Boxd
    private _machineId?: string
    private _home = ''
    private _root: string
    private _cwd: string

    constructor(
        private ctx: Context,
        private cfg: BoxdBackendConfig,
        private options: { cwd?: string; key?: string },
        id = randomUUID()
    ) {
        this.sessionId = id
        this._root = options.cwd || '~'
        this._cwd = this._root
    }

    get cwd() {
        return this._cwd
    }

    async connect() {
        if (this._connecting) {
            await this._connecting
            return
        }

        const task = (async () => {
            if (!this.cfg.enabled) {
                throw new Error('boxd backend is disabled.')
            }

            if (!this.cfg.apiKey) {
                throw new Error('boxd apiKey is empty.')
            }

            // The SDK is ESM only, so it is loaded when boxd is used.
            const sdk = await import('@boxd-sh/sdk')
            const client = new sdk.Boxd({
                apiKey: this.cfg.apiKey,
                region: this.cfg.region || undefined
            })

            let machine: Awaited<ReturnType<typeof this.acquire>> | undefined

            try {
                machine = await this.acquire(client)
                await client.machines.waitUntilReady(machine.id, {
                    timeout: 180000
                })

                this._client = client
                this._machineId = machine.id
                await this.resolveRoot()
                this._connected = true
            } catch (err) {
                this._client = undefined
                this._machineId = undefined
                this._connected = false
                if (machine) {
                    await this.release(client, machine)
                }
                await client.close().catch(() => undefined)
                throw err
            }
        })()

        this._connecting = task
        try {
            await task
        } finally {
            if (this._connecting === task) {
                this._connecting = undefined
            }
        }
    }

    /** Finds the keep-alive machine of this session, or creates one. */
    private async acquire(client: Boxd) {
        const org = this.cfg.org || undefined
        // A keep-alive session finds its hibernated machine again by this
        // label. The install directory and name prefix keep two bots that
        // share an organization apart.
        const labels: Record<string, string> = { chatluna: 'computer' }
        if (this.cfg.keepAlive && this.options.key) {
            labels['chatluna-session'] = createHash('sha1')
                .update(
                    `${this.ctx.baseDir}:${this.cfg.namePrefix}:${this.options.key}`
                )
                .digest('hex')
                .slice(0, 32)
        }

        const found = labels['chatluna-session']
            ? (await client.machines.list({ org, labels })).find(
                  (item) =>
                      item.status !== 'destroyed' && item.status !== 'failed'
              )
            : undefined

        if (found) {
            const status = found.status
            if (status === 'hibernated') {
                await client.machines.wake(found.id)
            }
            if (status === 'stopped') {
                await client.machines.start(found.id)
            }
            return {
                id: found.id,
                created: false,
                woken: status === 'hibernated' || status === 'stopped'
            }
        }

        // Without keep-alive the machine is deleted when the session closes;
        // the one-day limit removes it if the bot stops before that.
        const params = {
            name: `${this.cfg.namePrefix}-${randomUUID().slice(0, 8)}`,
            org,
            labels,
            isolated: true,
            config: {
                autoSuspendTimeout: 0,
                autoDestroyTimeout: this.cfg.keepAlive ? 0 : 86400
            }
        }
        const created = this.cfg.snapshot
            ? await client.machines.create({
                  ...params,
                  fromSnapshot: this.cfg.snapshot
              })
            : await client.machines.create(params)
        return { id: created.id, created: true, woken: false }
    }

    /**
     * Undoes acquire() after a failed connect: deletes a machine it created,
     * hibernates a keep-alive machine it woke, leaves a running one alone.
     */
    private async release(
        client: Boxd,
        machine: { id: string; created: boolean; woken: boolean }
    ) {
        if (machine.created) {
            await client.machines.delete(machine.id).catch(() => undefined)
        } else if (machine.woken) {
            await client.machines.hibernate(machine.id).catch(() => undefined)
        }
    }

    /** Reads HOME and picks the session root. Throws when a check fails. */
    private async resolveRoot() {
        this._home = await this.probe('printf %s "$HOME"')
        if (!this._home.startsWith('/')) {
            throw new Error('Could not read HOME on the boxd machine.')
        }

        this._root = this._home
        if (this.options.cwd) {
            const cwd = this.toPath(this.options.cwd)
            const stat = await this.probe(
                `if [ -d ${quoteShell(cwd)} ]; then printf __dir__; fi`
            )
            if (stat === '__dir__') {
                this._root = cwd
            }
        }
        this._cwd = this._root
    }

    private async probe(command: string) {
        const result = await this.run(command, { timeout: 15000 })
        if (result.timedOut) {
            throw new Error(`boxd machine check timed out: ${command}`)
        }
        if (result.exitCode !== 0) {
            throw new Error(
                `boxd machine check failed with exit code ${result.exitCode}: ${command}`
            )
        }
        return result.stdout.trim()
    }

    async disconnect() {
        await this._connecting?.catch(() => undefined)

        if (!this._client || !this._machineId) {
            this._connected = false
            return
        }

        try {
            if (this.cfg.keepAlive && this.options.key) {
                await this._client.machines.hibernate(this._machineId)
            } else {
                await this._client.machines.delete(this._machineId)
            }
        } catch (err) {
            if (!(err instanceof Error && err.name === 'NotFoundError')) {
                throw err
            }
        } finally {
            await this._client.close().catch(() => undefined)
            this._client = undefined
            this._machineId = undefined
            this._connected = false
        }
    }

    isConnected() {
        return this._connected
    }

    async readFile(filePath: string, offset?: number, limit?: number) {
        try {
            const { client, id } = await this.machine()
            const target = this.toPath(filePath)
            if ((await client.machines.fs.stat(id, target)).isDir) {
                const result = await this.execute(
                    `find ${quoteShell(target)} -mindepth 1 -maxdepth 1 \\( -type d -printf '%p/\\n' -o -type f -printf '%p\\n' \\) | sort`
                )
                return result.stdout.trim()
            }

            const text = Buffer.from(
                await client.machines.fs.read(id, target)
            ).toString('utf8')
            if (offset == null && limit == null) {
                return text
            }

            const lines = text.split('\n')
            const start = offset != null ? Math.max(0, offset - 1) : 0
            const end = limit != null ? start + limit : lines.length
            return lines
                .slice(start, end)
                .map((line, idx) => `${start + idx + 1}: ${line}`)
                .join('\n')
        } catch (err) {
            logger.error(err)
            throw new Error(
                `Failed to read ${filePath}: ${getErrorMessage(err)}`
            )
        }
    }

    async writeFile(filePath: string, content: FileContent) {
        try {
            const { client, id } = await this.machine()
            const target = this.toPath(filePath)
            if (typeof content === 'string') {
                const before = (await client.machines.fs.exists(id, target))
                    ? Buffer.from(
                          await client.machines.fs.read(id, target)
                      ).toString('utf8')
                    : ''
                await client.machines.fs.write(id, target, content)
                return { type: 'text' as const, before, after: content }
            }

            await client.machines.fs.write(id, target, content)
            return { type: 'binary' as const }
        } catch (err) {
            logger.error(err)
            throw new Error(
                `Failed to write ${filePath}: ${getErrorMessage(err)}`
            )
        }
    }

    async hashFiles(paths: string[]) {
        const { client, id } = await this.machine()
        const hashes = await this.execute(
            buildHashCommand(paths.map((file) => [file, this.toPath(file)])),
            { timeout: 30000 }
        )
            .then((result) => readHashCommandOutput(result))
            .catch(() => new Map<string, string>())
        const missing = paths.filter((file) => !hashes.has(file))
        await Promise.all(
            missing.map(async (file) => {
                const data = await client.machines.fs
                    .read(id, this.toPath(file))
                    .catch(() => undefined)

                if (!data) {
                    return
                }

                hashes.set(file, createHash('sha1').update(data).digest('hex'))
            })
        )
        return hashes
    }

    async editFile(
        filePath: string,
        oldString: string,
        newString: string,
        replaceCount?: number
    ) {
        const result = replaceFileContent(
            await this.readFile(filePath),
            oldString,
            newString,
            replaceCount
        )
        if (!result.success) return result
        if (result.before === result.after) return result

        await this.writeFile(filePath, result.after)
        return result
    }

    async grep(pattern: string, searchPath?: string, include?: string) {
        try {
            const dir = searchPath ? this.toPath(searchPath) : this._root
            if (!include) {
                const result = await this.execute(
                    `grep -R -nE ${quoteShell(pattern)} ${quoteShell(dir)}`
                )
                return [result.stdout, result.stderr]
                    .filter(Boolean)
                    .join('\n')
                    .split('\n')
                    .filter(Boolean)
            }

            const found = await this.findFiles(dir, include)
            if (found.files.length < 1) {
                return found.errors
            }

            // The file list can be longer than one command line allows.
            const { client, id } = await this.machine()
            const list = `/tmp/.chatluna-grep-${randomUUID()}`
            await client.machines.fs.write(id, list, found.files.join('\0'))
            const result = await this.execute(
                `xargs -0 -r grep -nHE -e ${quoteShell(pattern)} -- < ${quoteShell(list)}`
            ).finally(() =>
                this.run(`rm -f ${quoteShell(list)}`, {
                    cwd: '/',
                    timeout: 15000
                }).catch(() => undefined)
            )
            // find errors stay in the result, so a partial search shows.
            return [result.stdout, result.stderr]
                .filter(Boolean)
                .join('\n')
                .split('\n')
                .filter(Boolean)
                .concat(found.errors)
        } catch (err) {
            logger.error(err)
            throw new Error(`Failed to grep: ${getErrorMessage(err)}`)
        }
    }

    async glob(pattern: string, searchPath?: string) {
        try {
            const dir = searchPath ? this.toPath(searchPath) : this._root
            const found = await this.findFiles(dir, pattern)
            return [...found.files, ...found.errors]
        } catch (err) {
            logger.error(err)
            throw new Error(`Failed to glob: ${getErrorMessage(err)}`)
        }
    }

    /**
     * Lists the files under dir that match a glob, like the local backend:
     * the pattern is matched against the path relative to dir, the full path
     * and the file name.
     */
    private async findFiles(dir: string, pattern: string) {
        const result = await this.execute(
            `find ${quoteShell(dir)} -type f -print0`
        )
        const root = dir.replace(/\/+$/, '')
        const files = result.stdout.split('\0').filter((file) => {
            if (!file) return false
            const rel = file.startsWith(`${root}/`)
                ? file.slice(root.length + 1)
                : file
            const name = file.slice(file.lastIndexOf('/') + 1)
            return micromatch.some([rel, file, name], pattern, { dot: true })
        })
        return { files, errors: result.stderr.split('\n').filter(Boolean) }
    }

    async execute(command: string, options: ExecuteOptions = {}) {
        const cwd = options.workdir ? this.toPath(options.workdir) : this._cwd
        const result = await this.run(command, {
            cwd,
            env: options.env,
            timeout: options.timeout,
            signal: options.signal
        })
        // A missing workdir fails the command; keep the last good one then.
        if (
            cwd !== this._cwd &&
            (result.exitCode === 0 || (await this.isDir(cwd)))
        ) {
            this._cwd = cwd
        }
        return result
    }

    async readAsset(filePath: string) {
        try {
            const { client, id } = await this.machine()
            return Buffer.from(
                await client.machines.fs.read(id, this.toPath(filePath))
            ).toString('base64')
        } catch (err) {
            logger.error(err)
            throw new Error(
                `Failed to read asset ${filePath}: ${getErrorMessage(err)}`
            )
        }
    }

    async openAsset(filePath: string) {
        try {
            const { client, id } = await this.machine()
            const target = this.toPath(filePath)
            const info = await client.machines.fs.stat(id, target)
            const mime = mimeTypes.lookup(filePath)
            return {
                stream: Readable.from(
                    client.machines.fs.readStream(id, target),
                    {
                        objectMode: false
                    }
                ),
                size: info.size,
                mimeType: mime === false ? undefined : mime
            }
        } catch (err) {
            logger.error(err)
            throw new Error(
                `Failed to open asset ${filePath}: ${getErrorMessage(err)}`
            )
        }
    }

    async getTempDir() {
        const result = await this.execute(
            '[ -n "$TMPDIR" ] && printf %s "$TMPDIR" || printf /tmp'
        )
        return result.stdout.trim()
    }

    async createTerminal(options: TerminalOptions = {}) {
        try {
            const { client, id } = await this.machine()
            const callbacks = new Set<(data: string) => void>()
            const stream = client.machines.streamExec(id, {
                command: 'bash -l',
                tty: true,
                cols: options.cols ?? 80,
                rows: options.rows ?? 24,
                cwd: options.cwd ? this.toPath(options.cwd) : this._cwd
            })

            ;(async () => {
                const decoder = new TextDecoder()
                for await (const chunk of stream) {
                    const text = decoder.decode(chunk, { stream: true })
                    for (const cb of callbacks) {
                        cb(text)
                    }
                }
            })().catch((err) => logger.debug(err))

            return {
                id: randomUUID(),
                async onData(callback) {
                    callbacks.add(callback)
                    return () => {
                        callbacks.delete(callback)
                    }
                },
                async sendInput(data) {
                    stream.write(data)
                },
                async resize(cols, rows) {
                    stream.resize(cols, rows)
                },
                async kill() {
                    stream.close()
                }
            } satisfies TerminalHandle
        } catch (err) {
            logger.error(err)
            throw new Error(
                `Failed to create terminal: ${getErrorMessage(err)}`
            )
        }
    }

    async prepareBackgroundCommand(
        command: string,
        marker: string,
        _options: ExecuteOptions = {}
    ) {
        return buildPosixBackgroundCommand(command, marker)
    }

    async getDesktopInfo(): Promise<DesktopInfo | undefined> {
        return undefined
    }

    async screenshot(): Promise<ScreenshotResult> {
        throw new Error('Desktop is not enabled for this boxd session.')
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async desktopAction(action: DesktopAction) {
        throw new Error('Desktop is not enabled for this boxd session.')
    }

    async getDesktopStream(): Promise<StreamHandle | undefined> {
        return undefined
    }

    async isInScope() {
        return true
    }

    getScopePath() {
        return this._root
    }

    private async isDir(target: string) {
        const { client, id } = await this.machine()
        return client.machines.fs
            .stat(id, target)
            .then((info) => info.isDir)
            .catch(() => false)
    }

    private async machine() {
        if (!this._client || !this._machineId) {
            await this.connect()
        }

        return { client: this._client!, id: this._machineId! }
    }

    private async run(
        command: string,
        opts: {
            cwd?: string
            env?: Record<string, string>
            timeout?: number
            signal?: AbortSignal
        }
    ): Promise<ExecuteResult> {
        if (opts.signal?.aborted) {
            throw opts.signal.reason ?? new Error('Aborted')
        }

        const { client, id } = await this.machine()
        const stream = client.machines.streamExec(id, {
            command,
            cwd: opts.cwd,
            env: opts.env,
            closeStdin: true
        })
        const out = { stdout: '', stderr: '' }
        const read = async (key: keyof typeof out) => {
            const decoder = new TextDecoder()
            for await (const chunk of stream[key]) {
                out[key] += decoder.decode(chunk, { stream: true })
            }
            out[key] += decoder.decode()
        }
        const reading = Promise.all([read('stdout'), read('stderr')]).catch(
            () => undefined
        )

        // close() before the call is up never settles wait(), so the timeout
        // and the abort also end the wait themselves.
        let stop: (err: unknown) => void = () => undefined
        const stopped = new Promise<never>((_resolve, reject) => {
            stop = reject
        })
        stopped.catch(() => undefined)
        let timedOut = false
        const timer = opts.timeout
            ? setTimeout(() => {
                  timedOut = true
                  stream.close()
                  stop(new Error('Command timed out.'))
              }, opts.timeout)
            : undefined
        const onAbort = () => {
            stream.close()
            stop(opts.signal!.reason ?? new Error('Aborted'))
        }
        opts.signal?.addEventListener('abort', onAbort, { once: true })
        if (opts.signal?.aborted) onAbort()

        try {
            const exitCode = await Promise.race([stream.wait(), stopped])
            await reading
            return { exitCode, ...out, signal: undefined, timedOut: false }
        } catch (err) {
            if (opts.signal?.aborted) {
                throw opts.signal.reason ?? err
            }
            if (!timedOut) {
                throw err
            }
            return { exitCode: 124, ...out, signal: undefined, timedOut: true }
        } finally {
            clearTimeout(timer)
            opts.signal?.removeEventListener('abort', onAbort)
        }
    }

    private toPath(value: string) {
        if (value === '~') {
            return this._home
        }

        if (value.startsWith('~/')) {
            return `${this._home}/${value.slice(2)}`
        }

        if (value.startsWith('/')) {
            return value
        }

        return `${this._cwd.replace(/[\\/]+$/, '')}/${value}`
    }
}
