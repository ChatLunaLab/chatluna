import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { Context } from 'koishi'
import { ChatLunaPlugin } from 'koishi-plugin-chatluna/services/chat'
import { Config } from '..'
import { SearchManager, SearchProvider } from '../provide'
import { SearchResult } from '../types'

type WebRouterResult = {
    url: string
    title?: string
    content?: string
}

class WebRouterSearchProvider extends SearchProvider {
    name = 'webrouter'

    async search(
        query: string,
        limit = this.config.topK
    ): Promise<SearchResult[]> {
        const client = new Client({ name: 'chatluna-search', version: '1.0.0' })
        const token = this.config.webrouterToken
        const transport = new StreamableHTTPClientTransport(
            new URL(this.config.webrouterURL),
            {
                requestInit: {
                    headers: token ? { Authorization: `Bearer ${token}` } : {}
                },
                fetch: (url, init) =>
                    this._plugin.fetch(
                        url as Parameters<ChatLunaPlugin['fetch']>[0],
                        (init?.method === 'DELETE'
                            ? { ...init, signal: AbortSignal.timeout(5000) }
                            : init) as Parameters<ChatLunaPlugin['fetch']>[1]
                    ) as unknown as ReturnType<FetchLike>
            }
        )

        try {
            await client.connect(transport)
            const result = await client.callTool({
                name: 'search',
                arguments: { query, max_results: limit, data_apis: false }
            })
            if (result.isError) {
                throw new Error('WebRouter MCP search failed')
            }

            const { results = [] } = result.structuredContent as {
                results?: WebRouterResult[]
            }
            return results.slice(0, limit).map((row) => ({
                title: row.title ?? row.url,
                url: row.url,
                description: row.content ?? ''
            }))
        } finally {
            // A failed session cleanup must not discard a search result.
            await transport.terminateSession().catch(() => {})
            await client.close()
        }
    }
}

export function apply(
    ctx: Context,
    config: Config,
    plugin: ChatLunaPlugin,
    manager: SearchManager
) {
    if (config.searchEngine.includes('webrouter')) {
        manager.addProvider(new WebRouterSearchProvider(ctx, config, plugin))
    }
}
