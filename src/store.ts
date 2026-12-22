import type {
  AddTodoInput,
  ArchiveChunkMeta,
  CurrentContext,
  SpaceCatalog,
  Todo,
  TodoSpace
} from './types'

export const STORE_KEY = 'todospace'
export const ARCHIVE_KEY_PREFIX = 'todospace:archive:'
export const TITLE_MAX = 200

export const RECENT_ARCHIVED_KEEP = 50
export const ARCHIVE_CHUNK_SIZE = 100
export const ARCHIVE_PAGE_DEFAULT = 50
export const ARCHIVE_PAGE_MAX = 200

export function emptySpace(): TodoSpace {
  return { version: 2, active: [], recentArchived: [], archiveIndex: [] }
}

export function emptyCatalog(): SpaceCatalog {
  return {
    projects: [],
    workspaces: [],
    agents: [],
    current: {
      workspaceId: null,
      workspaceName: null,
      projectId: null,
      projectName: null,
      agentKey: null,
      agentName: null,
      agentKind: null
    }
  }
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

export function normalizeTodo(value: unknown): Todo | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const id = asString(row.id)
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  if (!id || !title) return null
  const done = row.done === true
  return {
    id,
    title: title.slice(0, TITLE_MAX),
    done,
    doneAt: done ? asNumber(row.doneAt, 0) || null : null,
    archived: row.archived === true,
    createdAt: asNumber(row.createdAt, 0),
    archivedAt: row.archived === true ? asNumber(row.archivedAt, 0) || null : null,
    projectId: asString(row.projectId),
    projectName: asString(row.projectName),
    workspaceId: asString(row.workspaceId),
    workspaceName: asString(row.workspaceName),
    agentKey: asString(row.agentKey),
    agentName: asString(row.agentName),
    agentKind: asString(row.agentKind)
  }
}

function normalizeTodoList(value: unknown): Todo[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const list: Todo[] = []
  for (const item of value) {
    const todo = normalizeTodo(item)
    if (!todo || seen.has(todo.id)) continue
    seen.add(todo.id)
    list.push(todo)
  }
  return list
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && item.length > 0))]
}

function normalizeMeta(value: unknown): ArchiveChunkMeta | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const key = asString(row.key)
  if (!key) return null
  return {
    key,
    month: typeof row.month === 'string' ? row.month : '',
    count: Math.max(0, Math.floor(asNumber(row.count, 0))),
    newestAt: typeof row.newestAt === 'number' && Number.isFinite(row.newestAt) ? row.newestAt : null,
    oldestAt: typeof row.oldestAt === 'number' && Number.isFinite(row.oldestAt) ? row.oldestAt : null,
    projectIds: normalizeStringList(row.projectIds),
    agentKeys: normalizeStringList(row.agentKeys)
  }
}

export function isLegacySpace(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return row.version === 1 || (Array.isArray(row.todos) && !Array.isArray(row.active))
}

export function legacyGroups(value: unknown): { active: Todo[]; archived: Todo[] } | null {
  if (!isLegacySpace(value)) return null
  const row = value as Record<string, unknown>
  const todos = normalizeTodoList(row.todos)
  return {
    active: todos.filter((todo) => !todo.archived),
    archived: todos.filter((todo) => todo.archived)
  }
}

export function normalizeSpace(value: unknown): TodoSpace {
  if (!value || typeof value !== 'object') return emptySpace()
  const row = value as Record<string, unknown>
  const archiveIndex = Array.isArray(row.archiveIndex)
    ? row.archiveIndex
        .map(normalizeMeta)
        .filter((meta): meta is ArchiveChunkMeta => meta !== null)
    : []
  return {
    version: 2,
    active: normalizeTodoList(row.active),
    recentArchived: normalizeTodoList(row.recentArchived),
    archiveIndex
  }
}

export function normalizeChunk(value: unknown): Todo[] {
  if (!value || typeof value !== 'object') return []
  const row = value as Record<string, unknown>
  return normalizeTodoList(row.todos)
}

export function cleanTitle(title: unknown): string {
  if (typeof title !== 'string') {
    throw invalid('待办内容不能为空')
  }
  const next = title.trim()
  if (!next) {
    throw invalid('待办内容不能为空')
  }
  return next.slice(0, TITLE_MAX)
}

function monthOf(timestamp: number): string {
  if (!timestamp) return 'unknown'
  const date = new Date(timestamp)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

export function archiveChunkKey(now: number, seq: number, suffix?: string): string {
  const random = suffix ?? Math.random().toString(36).slice(2, 8).padEnd(6, '0')
  return `${ARCHIVE_KEY_PREFIX}${monthOf(now)}-${now.toString(36)}-${seq}-${random}`
}

export function makeChunkMeta(key: string, todos: Todo[], fallbackTime = 0): ArchiveChunkMeta {
  const times = todos
    .map((todo) => todo.archivedAt ?? todo.createdAt ?? 0)
    .filter((time) => Number.isFinite(time) && time > 0)
  const newestAt = times.length ? Math.max(...times) : null
  const oldestAt = times.length ? Math.min(...times) : null
  return {
    key,
    month: monthOf(newestAt ?? fallbackTime),
    count: todos.length,
    newestAt,
    oldestAt,
    projectIds: [
      ...new Set(todos.map((todo) => todo.projectId).filter((id): id is string => Boolean(id)))
    ],
    agentKeys: [
      ...new Set(todos.map((todo) => todo.agentKey).filter((key): key is string => Boolean(key)))
    ]
  }
}

export function archiveTotal(space: TodoSpace): number {
  return (
    space.recentArchived.length +
    space.archiveIndex.reduce((sum, meta) => sum + Math.max(0, meta.count), 0)
  )
}

export function addTodo(
  space: TodoSpace,
  input: AddTodoInput,
  catalog: SpaceCatalog,
  now: number,
  id: string
): { space: TodoSpace; todo: Todo } {
  const title = cleanTitle(input.title)
  const current = catalog.current
  const project =
    input.projectId == null
      ? { id: null, name: null }
      : catalog.projects.find((item) => item.id === input.projectId) ?? {
          id: input.projectId,
          name: input.projectId
        }
  const agent =
    input.agentKey == null
      ? { key: null, name: null, kind: null, workspaceId: null, workspaceName: null }
      : (() => {
          const found = catalog.agents.find((item) => item.key === input.agentKey)
          return found
            ? {
                key: found.key,
                name: found.title,
                kind: found.agent,
                workspaceId: found.workspaceId,
                workspaceName: found.workspaceName
              }
            : {
                key: input.agentKey,
                name: input.agentKey,
                kind: null,
                workspaceId: current.workspaceId,
                workspaceName: current.workspaceName
              }
        })()

  const workspace =
    agent.workspaceId != null
      ? catalog.workspaces.find((item) => item.id === agent.workspaceId)
      : project.id
        ? catalog.workspaces.find((item) => item.projectId === project.id)
        : undefined

  const todo: Todo = {
    id,
    title,
    done: false,
    doneAt: null,
    archived: false,
    createdAt: now,
    archivedAt: null,
    projectId: project.id,
    projectName: project.name ?? workspace?.projectName ?? null,
    workspaceId: workspace?.id ?? agent.workspaceId ?? null,
    workspaceName: workspace?.name ?? agent.workspaceName ?? null,
    agentKey: agent.key,
    agentName: agent.name,
    agentKind: agent.kind
  }

  const afterId = asString(input.afterId)
  const anchorIndex = afterId ? space.active.findIndex((item) => item.id === afterId) : -1
  const active =
    anchorIndex >= 0
      ? [...space.active.slice(0, anchorIndex + 1), todo, ...space.active.slice(anchorIndex + 1)]
      : [todo, ...space.active]

  return { space: { ...space, active }, todo }
}

export function updateTodoInList(
  todos: Todo[],
  id: string,
  title: unknown
): { todos: Todo[]; todo: Todo } {
  const index = todos.findIndex((item) => item.id === id)
  if (index < 0) throw invalid('找不到这条待办')
  const todo = { ...todos[index]!, title: cleanTitle(title) }
  const next = todos.slice()
  next[index] = todo
  return { todos: next, todo }
}

export function updateActiveTodo(
  space: TodoSpace,
  id: string,
  title: unknown
): { space: TodoSpace; todo: Todo } {
  const result = updateTodoInList(space.active, id, title)
  return { space: { ...space, active: result.todos }, todo: result.todo }
}

export function setTodoDone(
  space: TodoSpace,
  id: string,
  done: boolean,
  now: number
): { space: TodoSpace; todo: Todo } {
  const index = space.active.findIndex((item) => item.id === id)
  if (index < 0) throw invalid('找不到这条待办')
  const current = space.active[index]!
  if (current.done === done) return { space, todo: current }
  const todo = { ...current, done, doneAt: done ? now : null }
  const active = space.active.slice()
  active[index] = todo
  return { space: { ...space, active }, todo }
}

function packRecentArchived(
  existing: Todo[],
  additions: Todo[]
): { recentArchived: Todo[]; recentAdded: Todo[]; spillChunks: Todo[][] } {
  let recentArchived = [...additions, ...existing]
  const spillChunks: Todo[][] = []
  if (recentArchived.length >= RECENT_ARCHIVED_KEEP + ARCHIVE_CHUNK_SIZE) {
    const spill = recentArchived.slice(RECENT_ARCHIVED_KEEP)
    recentArchived = recentArchived.slice(0, RECENT_ARCHIVED_KEEP)
    for (let index = 0; index < spill.length; index += ARCHIVE_CHUNK_SIZE) {
      spillChunks.push(spill.slice(index, index + ARCHIVE_CHUNK_SIZE))
    }
  }
  const recentIds = new Set(recentArchived.map((todo) => todo.id))
  return {
    recentArchived,
    recentAdded: additions.filter((todo) => recentIds.has(todo.id)),
    spillChunks
  }
}

export function archiveTodo(
  space: TodoSpace,
  id: string,
  now: number
): { space: TodoSpace; todo: Todo; spill: Todo[] } {
  const index = space.active.findIndex((item) => item.id === id)
  if (index < 0) throw invalid('找不到这条待办')
  const todo: Todo = { ...space.active[index]!, archived: true, archivedAt: now }
  const active = space.active.filter((item) => item.id !== id)
  const packed = packRecentArchived(space.recentArchived, [todo])
  return {
    space: { ...space, active, recentArchived: packed.recentArchived },
    todo,
    spill: packed.spillChunks.flat()
  }
}

export function archiveCompletedTodos(
  space: TodoSpace,
  now: number
): {
  space: TodoSpace
  archived: Todo[]
  recentAdded: Todo[]
  spillChunks: Todo[][]
} {
  const archived = space.active
    .filter((todo) => todo.done)
    .map((todo) => ({ ...todo, archived: true, archivedAt: now }))
  if (archived.length === 0) {
    return { space, archived: [], recentAdded: [], spillChunks: [] }
  }
  const active = space.active.filter((todo) => !todo.done)
  const packed = packRecentArchived(space.recentArchived, archived)
  return {
    space: { ...space, active, recentArchived: packed.recentArchived },
    archived,
    recentAdded: packed.recentAdded,
    spillChunks: packed.spillChunks
  }
}

export function removeRecentTodo(
  space: TodoSpace,
  id: string
): { space: TodoSpace; todo: Todo } | null {
  const index = space.recentArchived.findIndex((item) => item.id === id)
  if (index < 0) return null
  const todo = space.recentArchived[index]!
  return {
    space: { ...space, recentArchived: space.recentArchived.filter((item) => item.id !== id) },
    todo
  }
}

export function unarchiveTodo(todo: Todo): Todo {
  return { ...todo, archived: false, archivedAt: null }
}

export function prependActiveTodo(space: TodoSpace, todo: Todo): TodoSpace {
  return {
    ...space,
    active: [todo, ...space.active.filter((item) => item.id !== todo.id)]
  }
}

export function restoreRecentTodo(
  space: TodoSpace,
  id: string
): { space: TodoSpace; todo: Todo } | null {
  const removed = removeRecentTodo(space, id)
  if (!removed) return null
  const todo = unarchiveTodo(removed.todo)
  return { space: prependActiveTodo(removed.space, todo), todo }
}

function reorderList(list: Todo[], orderedIds: string[]): Todo[] {
  if (!Array.isArray(orderedIds) || orderedIds.some((id) => typeof id !== 'string')) {
    throw invalid('排序数据无效')
  }
  const byId = new Map(list.map((todo) => [todo.id, todo]))
  const unique = new Set(orderedIds)
  if (unique.size !== orderedIds.length) {
    throw invalid('排序数据无效')
  }
  for (const id of orderedIds) {
    if (!byId.has(id)) {
      throw invalid('排序数据无效')
    }
  }
  const visible = new Set(orderedIds)
  const nextVisible = orderedIds.map((id) => byId.get(id)!)
  const nextList: Todo[] = []
  let index = 0
  for (const todo of list) {
    if (visible.has(todo.id)) nextList.push(nextVisible[index++]!)
    else nextList.push(todo)
  }
  return nextList
}

export function reorderActiveTodos(space: TodoSpace, orderedIds: string[]): TodoSpace {
  return { ...space, active: reorderList(space.active, orderedIds) }
}

export function matchesArchiveFilter(
  todo: Todo,
  projectId: string | null | undefined,
  agentKey: string | null | undefined
): boolean {
  if (projectId && todo.projectId !== projectId) return false
  if (agentKey && todo.agentKey !== agentKey) return false
  return true
}

export function metaMatchesFilter(
  meta: ArchiveChunkMeta,
  projectId: string | null | undefined,
  agentKey: string | null | undefined
): boolean {
  if (projectId && !meta.projectIds.includes(projectId)) return false
  if (agentKey && !meta.agentKeys.includes(agentKey)) return false
  return true
}

export function pickCurrentAgent(
  agents: SpaceCatalog['agents'],
  workspaceId: string | null
): SpaceCatalog['agents'][number] | null {
  const scoped = workspaceId ? agents.filter((agent) => agent.workspaceId === workspaceId) : agents
  return (
    scoped.find((agent) => agent.state === 'working') ??
    scoped.find((agent) => agent.state === 'blocked' || agent.state === 'waiting') ??
    scoped[0] ??
    null
  )
}

export function currentChatAgent(catalog: SpaceCatalog): SpaceCatalog['agents'][number] | null {
  if (catalog.current.agentKey) {
    const matched = catalog.agents.find((agent) => agent.key === catalog.current.agentKey)
    if (matched) return matched
  }
  return pickCurrentAgent(catalog.agents, catalog.current.workspaceId)
}

export function withCurrent(
  catalog: Omit<SpaceCatalog, 'current'> & { current?: CurrentContext },
  current: CurrentContext
): SpaceCatalog {
  return { ...catalog, current }
}
