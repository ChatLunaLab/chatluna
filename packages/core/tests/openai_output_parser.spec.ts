import { ok, rejects } from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
    AIMessageChunk as AdapterChunk,
    type BaseMessage
} from '@langchain/core/messages'
import { expect } from 'chai'
import type { ChatLunaChatModel } from '../src/llm-core/platform/model'

const require = createRequire(import.meta.url)
const { AIMessage, AIMessageChunk } =
    require('@langchain/core/messages') as typeof import('@langchain/core/messages')
const { OutputParserException } =
    require('@langchain/core/output_parsers') as typeof import('@langchain/core/output_parsers')
const { ChatPromptTemplate } =
    require('@langchain/core/prompts') as typeof import('@langchain/core/prompts')
const { RunnableLambda } =
    require('@langchain/core/runnables') as typeof import('@langchain/core/runnables')
const { createOpenAIAgent } =
    require('../lib/llm-core/agent/index.cjs') as typeof import('../src/llm-core/agent')

function makeAgent(...messages: BaseMessage[]) {
    const llm = RunnableLambda.from(() => {
        const message = messages.shift()
        ok(message)
        return message
    })
    return createOpenAIAgent({
        llm: llm as unknown as ChatLunaChatModel,
        tools: [],
        prompt: ChatPromptTemplate.fromMessages([['human', 'Test']])
    })
}

const args = { is_final: true, messages: [] }

function replyChunk() {
    return new AdapterChunk({
        content: '',
        tool_call_chunks: [
            {
                id: 'call-1',
                name: 'character_reply',
                args: JSON.stringify(args),
                index: 0
            }
        ]
    })
}

describe('OpenAI agent tool calls', () => {
    it('reads tool calls from another loaded copy of LangChain', async () => {
        const message = replyChunk()
        expect(message).not.to.be.instanceOf(AIMessageChunk)
        expect(message.additional_kwargs).not.to.have.property('tool_calls')

        const result = await makeAgent(message).invoke({ steps: [] })

        ok(Array.isArray(result))
        expect(result[0]).to.include({
            tool: 'character_reply',
            toolCallId: 'call-1'
        })
        expect(result[0].toolInput).to.deep.equal(args)
    })

    it('reports invalid calls from another loaded copy of LangChain', async () => {
        const message = new AdapterChunk({
            content: '',
            tool_call_chunks: [
                {
                    id: 'call-1',
                    name: 'character_reply',
                    args: '[]',
                    index: 0
                }
            ]
        })
        expect(message.invalid_tool_calls).to.have.length(1)

        await rejects(
            makeAgent(message).invoke({ steps: [] }),
            OutputParserException
        )
    })

    it('switches back to tool calls after a legacy function call', async () => {
        const legacy = new AIMessage({
            content: '',
            additional_kwargs: {
                function_call: { name: 'legacy_reply', arguments: '{}' }
            }
        })
        const agent = makeAgent(legacy, replyChunk())

        expect(await agent.invoke({ steps: [] })).to.have.property(
            'tool',
            'legacy_reply'
        )
        const result = await agent.invoke({ steps: [] })

        ok(Array.isArray(result))
        expect(result[0]).to.have.property('tool', 'character_reply')
    })
})
