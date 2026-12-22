import type { OrcaWorkerApi } from 'orca/worker'
import { writeClipboard } from './clipboard'
import { loadCatalog } from './catalog'
import { Persist, loadInitialSpace } from './persist'
import {
  ARCHIVE_PAGE_DEFAULT,
  ARCHIVE_PAGE_MAX,
  addTodo,
  archiveChunkKey,
  archiveCompletedTodos,
  archiveTodo,
  archiveTotal,
  currentChatAgent,
  makeChunkMeta,
  matchesArchiveFilter,
  metaMatchesFilter,
  prependActiveTodo,
  reorderActiveTodos,
  restoreRecentTodo,
  setTodoDone,
  unarchiveTodo,
  updateActiveTodo,
  updateTodoInList
} from './store'
import type {
  ArchiveChunkMeta,
  ArchivePage,
  ArchivePageInput,
  SpaceCatalog,
  SpaceDelta,
  SpaceSnapshot,
  Todo,
  TodoSpace
} from './types'
import './protocol'

const CATALOG_REFRESH_DEBOUNCE_MS = 200

type Session = {
  orca: OrcaWorkerApi
  persist: Persist
  space: TodoSpace
  catalog: SpaceCatalog | null
  lock: Promise<void>
}

let session: Session | null = null
let initPromise: Promise<Session> | null = null
let catalogTimer: ReturnType<typeof setTimeout> | null = null

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

function missingTodo(): never {
  throw invalid('找不到这条待办')
}

function noChat(): never {
  throw Object.assign(new Error('当前没有可写入的对话'), { code: 'unavailable' })
}

function chatComposerUnavailable(): never {
  throw Object.assign(new Error('当前是聊天对话，无法直接写入输入框'), { code: 'unavailable' })
}

async function createSession(orca: OrcaWorkerApi): Promise<Session> {
  const persist = new Persist(orca)
  const space = await loadInitialSpace(orca, persist)
  return { orca, persist, space, catalog: null, lock: Promise.resolve() }
}

function getSession(orca: OrcaWorkerApi): Promise<Session> {
  if (session) return Promise.resolve(session)
  if (!initPromise) {
    initPromise = createSession(orca)
      .then((created) => {
        session = created
        return created
      })
      .catch((error) => {
        initPromise = null
        throw error
      })
  }
  return initPromise
}

function serialize<T>(current: Session, task: () => Promise<T> | T): Promise<T> {
  const run = current.lock.then(task, task)
  current.lock = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

async function getCatalog(current: Session): Promise<SpaceCatalog> {
  if (current.catalog) return current.catalog
  const catalog = await loadCatalog(current.orca)
  current.catalog = catalog
  return catalog
}

function postDelta(current: Session, delta: SpaceDelta): void {
  current.orca.panels.post('space.delta', delta)
}

async function persistSpillChunks(
  current: Session,
  space: TodoSpace,
  spillChunks: Todo[][],
  now: number
): Promise<TodoSpace> {
  if (spillChunks.length === 0) return space
  const added: ArchiveChunkMeta[] = []
  let seq = space.archiveIndex.length
  for (const chunk of spillChunks) {
    const key = archiveChunkKey(now, seq, crypto.randomUUID().slice(0, 8))
    seq += 1
    await current.persist.writeChunk(key, chunk)
    added.push(makeChunkMeta(key, chunk, now))
  }
  return { ...space, archiveIndex: [...added, ...space.archiveIndex] }
}

function parseCursor(cursor: string | null | undefined): {
  segment: number
  offset: number
  nextId: string
} {
  if (!cursor) return { segment: 0, offset: 0, nextId: '' }
  const match = /^(\d+):(\d+):(.*)$/.exec(cursor)
  if (!match) throw invalid('分页游标无效')
  const segment = Number(match[1])
  const offset = Number(match[2])
  if (!Number.isInteger(segment) || !Number.isInteger(offset) || segment < 0 || offset < 0) {
    throw invalid('分页游标无效')
  }
  let nextId = ''
  try {
    nextId = decodeURIComponent(match[3] ?? '')
  } catch {
    throw invalid('分页游标无效')
  }
  return { segment, offset, nextId }
}

function nextCursorFor(
  segment: number,
  offset: number,
  source: Todo[],
  metas: ArchiveChunkMeta[],
  projectId: string | null,
  agentKey: string | null
): string | null {
  if (offset < source.length) {
    return `${segment}:${offset}:${encodeURIComponent(source[offset]!.id)}`
  }
  for (let nextSegment = segment + 1; nextSegment <= metas.length; nextSegment += 1) {
    const meta = metas[nextSegment - 1]!
    if (meta.count > 0 && metaMatchesFilter(meta, projectId, agentKey)) {
      return `${nextSegment}:0:`
    }
  }
  return null
}

async function readArchivePage(
  current: Session,
  input: ArchivePageInput | undefined
): Promise<ArchivePage> {
  const space = current.space
  const recent = space.recentArchived
  const metas = space.archiveIndex
  const totalSegments = 1 + metas.length
  const projectId = typeof input?.projectId === 'string' && input.projectId ? input.projectId : null
  const agentKey = typeof input?.agentKey === 'string' && input.agentKey ? input.agentKey : null
  const rawLimit =
    typeof input?.limit === 'number' && Number.isFinite(input.limit)
      ? Math.floor(input.limit)
      : ARCHIVE_PAGE_DEFAULT
  const limit = Math.min(ARCHIVE_PAGE_MAX, Math.max(1, rawLimit))

  const start = parseCursor(input?.cursor)
  if (start.segment >= totalSegments) {
    return { items: [], nextCursor: null, hasMore: false, archiveTotal: archiveTotal(space) }
  }

  let segment = start.segment
  let offset = start.offset
  const items: Todo[] = []
  let nextCursor: string | null = null
  let resumeWithId = start.nextId

  while (segment < totalSegments) {
    let source: Todo[]
    if (segment === 0) {
      source = recent
    } else {
      const meta = metas[segment - 1]!
      if (!metaMatchesFilter(meta, projectId, agentKey)) {
        segment += 1
        offset = 0
        resumeWithId = ''
        continue
      }
      source = await current.persist.readChunk(meta.key)
    }
    if (segment === start.segment) {
      if (resumeWithId) {
        const found = source.findIndex((todo) => todo.id === resumeWithId)
        offset = found >= 0 ? found : Math.min(start.offset, source.length)
      } else {
        offset = Math.min(start.offset, source.length)
      }
      resumeWithId = ''
    } else if (offset > source.length) {
      offset = source.length
    }
    while (offset < source.length && items.length < limit) {
      const todo = source[offset]!
      offset += 1
      if (matchesArchiveFilter(todo, projectId, agentKey)) items.push(todo)
    }
    if (items.length >= limit) {
      nextCursor = nextCursorFor(segment, offset, source, metas, projectId, agentKey)
      break
    }
    segment += 1
    offset = 0
  }

  return {
    items,
    nextCursor,
    hasMore: nextCursor !== null,
    archiveTotal: archiveTotal(space)
  }
}

async function findTodoById(current: Session, id: string): Promise<Todo | null> {
  const active = current.space.active.find((todo) => todo.id === id)
  if (active) return active
  const recent = current.space.recentArchived.find((todo) => todo.id === id)
  if (recent) return recent
  for (const meta of current.space.archiveIndex) {
    const todos = await current.persist.readChunk(meta.key)
    const found = todos.find((todo) => todo.id === id)
    if (found) return found
  }
  return null
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('space.get', async (): Promise<SpaceSnapshot> => {
    const current = await getSession(orca)
    const catalog = await getCatalog(current)
    return {
      todos: current.space.active,
      archiveTotal: archiveTotal(current.space),
      catalog
    }
  })

  orca.panels.handle('space.add', async (input) => {
    const current = await getSession(orca)
    return serialize(current, async () => {
      const catalog = await getCatalog(current)
      const result = addTodo(current.space, input, catalog, Date.now(), crypto.randomUUID())
      current.space = result.space
      current.persist.scheduleHot(current.space)
      const delta: SpaceDelta = {
        activeUpsert: [result.todo],
        activeOrder: current.space.active.map((todo) => todo.id),
        archiveTotal: archiveTotal(current.space)
      }
      postDelta(current, delta)
      return delta
    })
  })

  orca.panels.handle('space.update', async ({ id, title }) => {
    const current = await getSession(orca)
    return serialize(current, async () => {
      const total = archiveTotal(current.space)
      const activeIndex = current.space.active.findIndex((todo) => todo.id === id)
      if (activeIndex >= 0) {
        const result = updateActiveTodo(current.space, id, title)
        current.space = result.space
        current.persist.scheduleHot(current.space)
        const delta: SpaceDelta = { activeUpsert: [result.todo], archiveTotal: total }
        postDelta(current, delta)
        return delta
      }

      const recentIndex = current.space.recentArchived.findIndex((todo) => todo.id === id)
      if (recentIndex >= 0) {
        const result = updateTodoInList(current.space.recentArchived, id, title)
        current.space = { ...current.space, recentArchived: result.todos }
        current.persist.scheduleHot(current.space)
        const delta: SpaceDelta = { archiveUpsert: [result.todo], archiveTotal: total }
        postDelta(current, delta)
        return delta
      }

      for (const meta of current.space.archiveIndex) {
        const todos = await current.persist.readChunk(meta.key)
        if (!todos.some((todo) => todo.id === id)) continue
        const result = updateTodoInList(todos, id, title)
        await current.persist.writeChunk(meta.key, result.todos)
        const delta: SpaceDelta = { archiveUpsert: [result.todo], archiveTotal: total }
        postDelta(current, delta)
        return delta
      }
      missingTodo()
    })
  })

  orca.panels.handle('space.setDone', async ({ id, done }) => {
    const current = await getSession(orca)
    return serialize(current, () => {
      const result = setTodoDone(current.space, id, done === true, Date.now())
      if (result.space !== current.space) {
        current.space = result.space
        current.persist.scheduleHot(current.space)
      }
      const delta: SpaceDelta = {
        activeUpsert: [result.todo],
        archiveTotal: archiveTotal(current.space)
      }
      postDelta(current, delta)
      return delta
    })
  })

  orca.panels.handle('space.archive', async ({ id }) => {
    const current = await getSession(orca)
    return serialize(current, async () => {
      const now = Date.now()
      const result = archiveTodo(current.space, id, now)
      const nextSpace = await persistSpillChunks(
        current,
        result.space,
        result.spill.length > 0 ? [result.spill] : [],
        now
      )
      current.space = nextSpace
      if (result.spill.length > 0) {
        await current.persist.writeHot(nextSpace)
      } else {
        current.persist.scheduleHot(nextSpace)
      }
      const delta: SpaceDelta = {
        activeRemoveIds: [id],
        archiveUpsert: [result.todo],
        archiveTotal: archiveTotal(nextSpace)
      }
      postDelta(current, delta)
      return delta
    })
  })

  orca.panels.handle('space.archiveCompleted', async () => {
    const current = await getSession(orca)
    return serialize(current, async () => {
      const now = Date.now()
      const result = archiveCompletedTodos(current.space, now)
      if (result.archived.length === 0) {
        return {
          activeRemoveIds: [],
          archiveUpsert: [],
          archiveTotal: archiveTotal(current.space),
          archiveReset: false,
          archivedCount: 0
        }
      }
      const nextSpace = await persistSpillChunks(
        current,
        result.space,
        result.spillChunks,
        now
      )
      current.space = nextSpace
      if (result.spillChunks.length > 0) {
        await current.persist.writeHot(nextSpace)
      } else {
        current.persist.scheduleHot(nextSpace)
      }
      const delta: SpaceDelta = {
        activeRemoveIds: result.archived.map((todo) => todo.id),
        archiveUpsert: result.recentAdded,
        archiveTotal: archiveTotal(nextSpace),
        archiveReset: true,
        archivedCount: result.archived.length
      }
      postDelta(current, delta)
      return delta
    })
  })

  orca.panels.handle('space.restore', async ({ id }) => {
    const current = await getSession(orca)
    return serialize(current, async () => {
      const recent = restoreRecentTodo(current.space, id)
      if (recent) {
        current.space = recent.space
        current.persist.scheduleHot(current.space)
        const delta: SpaceDelta = {
          activeUpsert: [recent.todo],
          archiveRemoveIds: [id],
          archiveTotal: archiveTotal(current.space)
        }
        postDelta(current, delta)
        return delta
      }

      for (let index = 0; index < current.space.archiveIndex.length; index += 1) {
        const meta = current.space.archiveIndex[index]!
        const todos = await current.persist.readChunk(meta.key)
        const todoIndex = todos.findIndex((todo) => todo.id === id)
        if (todoIndex < 0) continue
        const remaining = todos.filter((todo) => todo.id !== id)
        let archiveIndex = current.space.archiveIndex
        if (remaining.length === 0) {
          await current.persist.deleteChunk(meta.key)
          archiveIndex = archiveIndex.filter((item) => item.key !== meta.key)
        } else {
          await current.persist.writeChunk(meta.key, remaining)
          const nextMeta = makeChunkMeta(meta.key, remaining, 0)
          archiveIndex = archiveIndex.map((item) => (item.key === meta.key ? nextMeta : item))
        }
        const todo = unarchiveTodo(todos[todoIndex]!)
        current.space = prependActiveTodo(
          { ...current.space, archiveIndex },
          todo
        )
        await current.persist.writeHot(current.space)
        const delta: SpaceDelta = {
          activeUpsert: [todo],
          archiveRemoveIds: [id],
          archiveTotal: archiveTotal(current.space)
        }
        postDelta(current, delta)
        return delta
      }
      missingTodo()
    })
  })

  orca.panels.handle('space.reorder', async ({ archived, ids }) => {
    const current = await getSession(orca)
    return serialize(current, () => {
      if (archived === true) {
        throw invalid('归档列表不支持拖拽排序')
      }
      const next = reorderActiveTodos(current.space, ids)
      current.space = next
      current.persist.scheduleHot(next)
      const delta: SpaceDelta = {
        activeOrder: ids,
        archiveTotal: archiveTotal(next)
      }
      postDelta(current, delta)
      return delta
    })
  })

  orca.panels.handle('space.archive.page', async (input) => {
    const current = await getSession(orca)
    return serialize(current, () => readArchivePage(current, input))
  })

  orca.panels.handle('space.insertToChat', async ({ id }) => {
    const current = await getSession(orca)
    return serialize(current, async () => {
      const todo = await findTodoById(current, id)
      if (!todo) missingTodo()
      const catalog = await getCatalog(current)
      const agent = currentChatAgent(catalog)
      if (!agent) {
        if (await writeClipboard(todo.title)) return { copied: true }
        noChat()
      }
      if (!agent.terminalId) {
        if (await writeClipboard(todo.title)) return { copied: true }
        chatComposerUnavailable()
      }
      const sent = await current.orca.host.call('terminal.sendText', {
        terminalId: agent.terminalId,
        text: todo.title,
        enter: false
      })
      if (!sent.accepted) {
        if (await writeClipboard(todo.title)) return { copied: true }
        throw Object.assign(new Error('无法写入当前对话'), { code: 'action_failed' })
      }
      return {}
    })
  })

  const scheduleCatalogRefresh = (): void => {
    if (catalogTimer) clearTimeout(catalogTimer)
    catalogTimer = setTimeout(() => {
      catalogTimer = null
      void (async () => {
        try {
          const catalog = await loadCatalog(orca)
          if (session) session.catalog = catalog
          orca.panels.post('catalog.changed', catalog)
        } catch (error) {
          orca.log(
            `catalog refresh failed: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      })()
    }, CATALOG_REFRESH_DEBOUNCE_MS)
  }

  orca.events.on('workspace.created', scheduleCatalogRefresh)
  orca.events.on('workspace.removed', scheduleCatalogRefresh)
  orca.events.on('workspace.changed', scheduleCatalogRefresh)
  orca.events.on('agent.status.changed', scheduleCatalogRefresh)
}

export async function deactivate(): Promise<void> {
  if (catalogTimer) {
    clearTimeout(catalogTimer)
    catalogTimer = null
  }
  const current = session
  session = null
  initPromise = null
  if (!current) return
  try {
    await current.lock.catch(() => undefined)
    await current.persist.flush()
  } catch (error) {
    current.orca.log(`flush failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
