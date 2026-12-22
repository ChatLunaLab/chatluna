import { z } from 'zod'
import { Context } from 'koishi'
import { ChatLunaPlugin } from 'koishi-plugin-chatluna/services/chat'
import { Config } from '..'
import { SearchManager, SearchProvider } from '../provide'
import { SearchResult } from '../types'

class ContextSearchProvider extends SearchProvider {
    name = 'context-dev'

    async search(
        query: string,
        limit = this.config.topK
    ): Promise<SearchResult[]> {
        const key = this.config.contextDevApiKey?.trim()
        if (!key || key.includes('${')) {
            throw new Error('Context.dev API key is missing or unresolved')
        }
        if (!query.trim() || query.length > 500) {
            throw new Error(
                'Context.dev search query must contain 1-500 characters'
            )
        }
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw new Error(
                'Context.dev search limit must be between 1 and 100'
            )
        }

        let stage = 'request'
        try {
            const response = await this._plugin.fetch(
                'https://api.context.dev/v1/search',
                {
                    method: 'POST',
                    redirect: 'error',
                    signal: AbortSignal.timeout(20000),
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${key}`
                    },
                    body: JSON.stringify({
                        query,
                        index: { id: 'web', highlights: {} },
                        limit
                    })
                }
            )
            if (!response.ok) {
                stage = `HTTP ${response.status}`
                await response.body?.cancel()
                throw new Error('Context.dev request failed')
            }

            stage = 'read'
            const reader = response.body.getReader()
            const chunks: Uint8Array[] = []
            let size = 0
            try {
                while (true) {
                    const chunk = await reader.read()
                    if (chunk.done) break
                    size += chunk.value.byteLength
                    if (size > 1048576) {
                        stage = 'size'
                        await reader.cancel()
                        throw new Error('Context.dev response is too large')
                    }
                    chunks.push(chunk.value)
                }
            } finally {
                reader.releaseLock()
            }

            stage = 'JSON'
            const payload = JSON.parse(Buffer.concat(chunks).toString())
            stage = 'schema'
            const data = z
                .object({
                    results: z.array(
                        z.object({
                            url: z
                                .string()
                                .url()
                                .regex(/^https?:\/\//i),
                            title: z.string(),
                            description: z.string(),
                            highlights: z.array(z.string()).optional()
                        })
                    )
                })
                .parse(payload)

            return data.results.slice(0, limit).map((item) => ({
                snippetOnly: true,
                title: item.title,
                url: item.url,
                description:
                    item.highlights?.join('\n\n').trim() || item.description
            }))
        } catch {
            throw new Error(`Context.dev search failed (${stage})`)
        }
    }
}

export function apply(
    ctx: Context,
    config: Config,
    plugin: ChatLunaPlugin,
    manager: SearchManager
) {
    if (config.searchEngine.includes('context-dev')) {
        manager.addProvider(new ContextSearchProvider(ctx, config, plugin))
    }
}
