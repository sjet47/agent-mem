/**
 * agent-mem — project-level file-based memory for DeepSeek Harness (dsh),
 * shared with Claude Code, Antigravity, and pi.
 * @module agent-mem
 */
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { resolveClaudeMemoryConfig } from '../../core/claude-memory.mjs'
import { memoryRootFor } from '../../core/git-root.mjs'
import { buildTopics, splitFrontmatter, type MemoryTopic } from '../../core/memory-index.mjs'
import { deleteTopic, loadTopics, readTopicBody, resolveInside } from '../../core/memory-store.mjs'
import { memoryDirFor, MEMORY_INDEX_NAME, memoryRootLabel } from '../../core/paths.mjs'
import { prepareMemory } from '../../core/prepare.mjs'
import { buildMemoryPrompt } from '../../core/prompt.mjs'
import {
  baselineFromSnapshot,
  buildMemoryRefresh,
  DEFAULT_REFRESH_MAX_CHARS,
  escapeFrameBody,
  probeIndex,
  sameIndex,
  type IndexSnapshot,
} from '../../core/refresh.mjs'

export const name = 'agent-mem'
export const inject = ['commands', 'connection', 'sessions'] as const

/** Producer `kind` published for silent injected memory-refresh messages. */
export const MEMORY_REFRESH_KIND = 'agent-mem'

export interface Config {
  /** Keep the plugin loaded but stop injecting memory and serving routes. */
  enabled: boolean
  /** Longest MEMORY.md snapshot placed in the system prompt. */
  snapshotMaxChars: number
  /** Largest memory file the browser may read in one request. */
  maxBodyBytes: number
  /** Announce MEMORY.md changes at the start of the turn after they happen. */
  memoryRefresh: boolean
  /** Longest MEMORY.md content copied into one refresh message. */
  memoryRefreshMaxChars: number
}

export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  snapshotMaxChars: z.number().default(16_000),
  maxBodyBytes: z.number().default(1024 * 1024),
  memoryRefresh: z.boolean().default(true),
  memoryRefreshMaxChars: z.number().min(1).default(DEFAULT_REFRESH_MAX_CHARS),
})

interface MemoryRecord {
  memoryDir: string
  memoryIndex: string
  label: string
  snapshot: string
  trackedIndex?: IndexSnapshot
  pendingRefresh?: { messageId: string; next: IndexSnapshot }
  fiber?: Fiber
}

interface TopicWire {
  title: string
  file: string
  hook: string
  indexed: boolean
  exists: boolean
  size?: number
  mtimeMs?: number
  type?: string
  description?: string
  modifiedMs?: number
  hasFrontmatter?: boolean
}

function toWire(topic: MemoryTopic): TopicWire {
  return {
    title: topic.title,
    file: topic.file,
    hook: topic.hook,
    indexed: topic.indexed,
    exists: topic.exists,
    ...(topic.size === undefined ? {} : { size: topic.size }),
    ...(topic.mtimeMs === undefined ? {} : { mtimeMs: topic.mtimeMs }),
    ...(topic.type === undefined ? {} : { type: topic.type }),
    ...(topic.description === undefined ? {} : { description: topic.description }),
    ...(topic.modifiedMs === undefined ? {} : { modifiedMs: topic.modifiedMs }),
    hasFrontmatter: topic.hasFrontmatter ?? false,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

function sessionCwd(ctx: Context, session: Session): string | undefined {
  try {
    const service = (ctx as unknown as { get?(name: string): unknown }).get?.('workingDirectory') as
      | { get(session: Session): string }
      | undefined
    const cwd = service?.get(session)
    if (typeof cwd === 'string' && cwd !== '') return cwd
  } catch {
    // Fall through to the header value.
  }
  return session.header.cwd
}

function buildFramedRefreshMessage(text: string): UserMessage {
  const framed = `<system-reminder>\n${escapeFrameBody(text)}\n</system-reminder>`
  return {
    id: randomUUID() as unknown as MessageId,
    role: 'user',
    content: [{ type: 'text', text: framed }],
    source: { kind: MEMORY_REFRESH_KIND },
  } as unknown as UserMessage
}

export function apply(ctx: Context, config: Config = Config()): void {
  const records = new Map<string, MemoryRecord>()

  function pathsFor(sessionId: string): { memoryDir: string; memoryIndex: string; label: string } | undefined {
    const session = ctx.sessions.get(sessionId as SessionId)
    if (session === undefined) return undefined
    const cwd = sessionCwd(ctx, session)
    if (cwd === undefined) return undefined
    const root = memoryRootFor(cwd)
    const memoryDir = memoryDirFor(resolveClaudeMemoryConfig(process.env), root)
    return {
      memoryDir,
      memoryIndex: join(memoryDir, MEMORY_INDEX_NAME),
      label: memoryRootLabel(root),
    }
  }

  function ensureRecord(sessionId: string): MemoryRecord | undefined {
    if (!config.enabled) return undefined
    const existing = records.get(sessionId)
    if (existing !== undefined) return existing
    const paths = pathsFor(sessionId)
    if (paths === undefined) return undefined
    try {
      const prepared = prepareMemory(paths.memoryDir)
      const record: MemoryRecord = {
        ...paths,
        snapshot: prepared.snapshot,
        ...(config.memoryRefresh ? { trackedIndex: baselineFromSnapshot(prepared.snapshot, prepared.stat) } : {}),
      }
      records.set(sessionId, record)
      return record
    } catch (error) {
      ctx.logger.warn(`agent-mem: cannot prepare memory dir: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  ctx.on('agent/created', (payload: { agent: Agent }) => {
    const sessionId = String(payload.agent.id)
    const record = ensureRecord(sessionId)
    if (record === undefined) return undefined
    const block = buildMemoryPrompt(record.memoryDir, record.snapshot, {
      leadingBlankLine: true,
      maxChars: config.snapshotMaxChars,
    })
    record.fiber = payload.agent.ctx.inject(['systemPrompt'], (scoped) => {
      scoped.systemPrompt.section({
        name: 'agent-mem:memory',
        order: 850,
        text: () => block,
        interpolate: false,
      })
    })
    return undefined
  })

  ctx.on('agent/disposed', (payload: { agent: Agent }) => {
    const sessionId = String(payload.agent.id)
    const record = records.get(sessionId)
    if (record?.fiber !== undefined) void record.fiber.dispose()
    records.delete(sessionId)
  })

  ctx.effect(() => () => {
    for (const record of records.values()) {
      if (record.fiber !== undefined) void record.fiber.dispose()
    }
    records.clear()
  })

  ctx.on('session/event', (session, event) => {
    if (event.type === 'user/message') {
      const messageId = String(event.data.id)
      for (const record of records.values()) {
        const pending = record.pendingRefresh
        if (pending === undefined || pending.messageId !== messageId) continue
        delete record.pendingRefresh
        return
      }
      return
    }
    if (event.type !== 'turn/end') return
    const record = records.get(String(session.id))
    if (record === undefined || !config.memoryRefresh) return
    try {
      if (record.pendingRefresh !== undefined) {
        delete record.pendingRefresh
        return
      }
      const probe = probeIndex(record.memoryIndex)
      if (probe.kind !== 'unstable') record.trackedIndex = probe
    } catch (error) {
      ctx.logger.warn(`agent-mem: cannot re-baseline the memory index: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (!config.enabled || !config.memoryRefresh) return decision
    if (decision.kind === 'reject' || payload.step !== 1) return decision
    if (payload.messages.length === 0) return decision
    try {
      const sessionId = String(payload.agent.id)
      const record = records.get(sessionId) ?? ensureRecord(sessionId)
      if (record === undefined) return decision
      const probe = probeIndex(record.memoryIndex, record.trackedIndex)
      if (probe.kind === 'unstable') return decision
      const previous = record.trackedIndex
      if (previous === undefined || sameIndex(previous, probe)) {
        record.trackedIndex = probe
        return decision
      }
      const plainText = buildMemoryRefresh({
        indexPath: record.memoryIndex,
        previous,
        current: probe,
        maxChars: config.memoryRefreshMaxChars,
      })
      const message = buildFramedRefreshMessage(plainText)
      const claimed = new Set(payload.messages.map((entry) => String(entry.id)))
      let insertAt = payload.messages.length
      for (let index = decision.messages.length - 1; index >= 0; index -= 1) {
        if (claimed.has(String(decision.messages[index].id))) {
          insertAt = index + 1
          break
        }
      }
      const messages = [...decision.messages.slice(0, insertAt), message, ...decision.messages.slice(insertAt)]
      record.pendingRefresh = { messageId: String(message.id), next: probe }
      return { ...decision, messages }
    } catch (error) {
      ctx.logger.warn(`agent-mem: cannot refresh the memory index: ${error instanceof Error ? error.message : String(error)}`)
      return decision
    }
  })

  ctx.effect(() =>
    ctx.commands.register({
      name: 'memory',
      description: "Open this project's memory browser (shared with Claude Code, agy, and pi)",
      handler: (invocation) => {
        if (!config.enabled) return { kind: 'success', text: 'agent-mem is disabled in this profile.' }
        const sessionId = String(invocation.agent.id)
        const record = ensureRecord(sessionId)
        if (record === undefined) return { kind: 'error', text: 'No working directory for this session.' }
        const raw = invocation.rawInput.trim()
        if (raw === 'path') {
          return { kind: 'success', text: record.memoryDir }
        }
        const topics = loadTopics(record.memoryDir)
        if (topics.length === 0) {
          return { kind: 'success', text: `No memories yet in ${record.label}. Ask the agent to remember something, or open /memory in the Web header.` }
        }
        const lines = topics.map((topic) => {
          const status = topic.exists ? '' : ' (missing)'
          const indexed = topic.indexed ? '' : ' (unindexed)'
          return `- ${topic.title}${status}${indexed} — ${topic.file}${topic.hook === '' ? '' : `: ${topic.hook}`}`
        })
        return { kind: 'success', text: `${record.label} · ${topics.length} topics\n${lines.join('\n')}` }
      },
    }),
  )

  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/agent-mem/list',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        if (!config.enabled) return json({ enabled: false, label: '', memoryDir: '', topics: [] })
        const sessionId = new URL(request.url).searchParams.get('session') ?? ''
        const record = ensureRecord(sessionId)
        if (record === undefined) return json({ error: 'unknown session' }, 404)
        const topics = loadTopics(record.memoryDir).map(toWire)
        return json({
          enabled: true,
          label: record.label,
          memoryDir: record.memoryDir,
          memoryIndex: record.memoryIndex,
          topics,
        })
      },
    }),
  )

  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/agent-mem/body',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        if (!config.enabled) return json({ error: 'disabled' }, 404)
        const url = new URL(request.url)
        const sessionId = url.searchParams.get('session') ?? ''
        const file = url.searchParams.get('file') ?? ''
        const record = ensureRecord(sessionId)
        if (record === undefined) return json({ error: 'unknown session' }, 404)
        if (file === '') return json({ error: 'missing file' }, 400)
        const target = resolveInside(record.memoryDir, file)
        if (target === undefined) return json({ error: 'unsafe path in MEMORY.md' }, 400)
        let size: number
        try {
          size = statSync(target).size
        } catch {
          return json({ error: 'file is missing' }, 404)
        }
        if (size > config.maxBodyBytes) {
          return json({ error: `file is larger than ${config.maxBodyBytes} bytes` }, 413)
        }
        const body = readTopicBody(record.memoryDir, file)
        if (!body.ok) return json({ error: body.error }, 404)
        if (Buffer.byteLength(body.text, 'utf8') > config.maxBodyBytes) {
          return json({ error: `file is larger than ${config.maxBodyBytes} bytes` }, 413)
        }
        return json({ file, text: splitFrontmatter(body.text).body, path: join(record.memoryDir, file) })
      },
    }),
  )

  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/agent-mem/delete',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        if (!config.enabled) return json({ error: 'disabled' }, 404)
        const sessionId = new URL(request.url).searchParams.get('session') ?? ''
        const record = ensureRecord(sessionId)
        if (record === undefined) return json({ error: 'unknown session' }, 404)
        let file = ''
        try {
          const payload = (await request.json()) as { file?: unknown }
          if (typeof payload.file === 'string') file = payload.file
        } catch {
          return json({ error: 'invalid body' }, 400)
        }
        if (file === '') return json({ error: 'missing file' }, 400)
        const topic = loadTopics(record.memoryDir).find((candidate) => candidate.file === file)
        if (topic === undefined) return json({ error: 'not a memory' }, 404)
        const result = deleteTopic(record.memoryDir, topic)
        return result.ok ? json({ ok: true }) : json({ error: result.error }, 500)
      },
    }),
  )

  ctx.logger.debug('agent-mem loaded')
}

export { buildTopics }
