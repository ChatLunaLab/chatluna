## koishi-plugin-chatluna-search-service

## [![npm](https://img.shields.io/npm/v/koishi-plugin-chatluna-search-service)](https://www.npmjs.com/package/koishi-plugin-chatluna-search-service) [![npm](https://img.shields.io/npm/dm/koishi-plugin-chatluna-search-service)](https://www.npmjs.com/package//koishi-plugin-chatluna-search-service)

> ChatLuna 的网络搜索服务插件，支持多源聚合搜索，包括 `Bing` | `Google` | `DuckDuckGo` | `Serper` | `Tavily` | `Context.dev` | `Keenable` | `MediaWiki`

[联网查询插件文档](https://chatluna.chat/ecosystem/plugin/search-service.html)

### Parallel (MCP)

在搜索引擎（`searchEngine`）中选择 `parallel` 启用，移除该选项即可关闭。启用后，ChatLuna 可以在对话中自动搜索，并将搜索词发送到 `https://mcp.parallel.ai/mcp`。此连接无需账号或 API 密钥，免费请求有速率限制。请求中的 User-Agent 包含插件名称和版本，方便 Parallel 统计免费 MCP 的总体用量。

Select **Parallel (MCP)** in Search Engine (`searchEngine`) to enable it, and remove it to turn it off. When enabled, ChatLuna can automatically send search queries to `https://mcp.parallel.ai/mcp` during chats. No account or API key is required. Free requests are rate limited. The User-Agent includes the plugin name and version so Parallel can measure aggregate free MCP usage.

### Context.dev (API)

Select `context-dev` in `searchEngine` and set `contextDevApiKey` to use Context.dev. Bing Web remains the default. Queries are sent to Context.dev using your account credits; Highlights become result descriptions, with the page description used when Highlights are empty. Context results use these snippets in every summary mode without automatically opening result pages. This does not change other providers or the explicit browser tools; their network access remains controlled by the host operator. Disable the provider by removing it from `searchEngine`. The key uses the existing Koishi secret setting; do not share configuration files containing it.

For an environment key, use the whole Koishi expression `${{ env.CONTEXT_DEV_API_KEY }}`. Do not embed it in a larger string: Koishi evaluates expressions before the provider receives the final key, so it cannot diagnose an already-evaluated partial expression.

在 `searchEngine` 中选择 `context-dev`，并填写 `contextDevApiKey` 即可启用。默认搜索引擎仍为 Bing Web。搜索词会发送到 Context.dev，并消耗该账号的 API 额度；结果摘要优先使用 Highlights，为空时使用页面描述。Context 结果在所有摘要模式下均使用这些片段，不会自动打开结果页面。其他搜索源和显式浏览器工具的行为不变，其网络访问仍由宿主运维人员控制。从 `searchEngine` 移除即可停用。密钥使用 Koishi 现有的私密设置，请勿分享含有密钥的配置文件。

使用环境变量时，请填写完整的 Koishi 表达式 `${{ env.CONTEXT_DEV_API_KEY }}`，不要与其他字符串拼接。Koishi 会先求值，再将最终密钥交给提供器，因此提供器无法识别已经求值的部分表达式错误。
