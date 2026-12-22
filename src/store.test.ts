import { assert, test } from 'orca/testing'
import { clipboardCommand, clipboardWritesEnabled } from './clipboard'
import {
  ARCHIVE_CHUNK_SIZE,
  RECENT_ARCHIVED_KEEP,
  addTodo,
  archiveCompletedTodos,
  archiveTodo,
  archiveTotal,
  emptyCatalog,
  emptySpace,
  legacyGroups,
  makeChunkMeta,
  matchesArchiveFilter,
  metaMatchesFilter,
  normalizeChunk,
  normalizeSpace,
  reorderActiveTodos,
  restoreRecentTodo,
  setTodoDone,
  updateActiveTodo,
  updateTodoInList
} from './store'
import type { SpaceCatalog, Todo, TodoSpace } from './types'

function catalog(): SpaceCatalog {
  return {
    ...emptyCatalog(),
    projects: [
      { id: 'p1', name: 'Alpha' },
      { id: 'p2', name: 'Beta' }
    ],
    workspaces: [
      { id: 'w1', name: 'alpha-main', projectId: 'p1', projectName: 'Alpha' },
      { id: 'w2', name: 'beta-main', projectId: 'p2', projectName: 'Beta' }
    ],
    agents: [
      {
        key: 'session:a1',
        title: 'Claude',
        agent: 'claude',
        state: 'working',
        terminalId: 'term-1',
        workspaceId: 'w1',
        workspaceName: 'alpha-main',
        projectId: 'p1',
        projectName: 'Alpha'
      },
      {
        key: 'session:a2',
        title: 'Codex',
        agent: 'codex',
        state: 'done',
        terminalId: 'term-2',
        workspaceId: 'w2',
        workspaceName: 'beta-main',
        projectId: 'p2',
        projectName: 'Beta'
      }
    ],
    current: {
      workspaceId: 'w1',
      workspaceName: 'alpha-main',
      projectId: 'p1',
      projectName: 'Alpha',
      agentKey: 'session:a1',
      agentName: 'Claude',
      agentKind: 'claude'
    }
  }
}

function archivedTodo(id: string, archivedAt: number, projectId: string | null = null): Todo {
  return {
    id,
    title: id,
    done: false,
    doneAt: null,
    archived: true,
    createdAt: archivedAt - 10,
    archivedAt,
    projectId,
    projectName: projectId,
    workspaceId: null,
    workspaceName: null,
    agentKey: null,
    agentName: null,
    agentKind: null
  }
}

test('adds unbound todos by default, newest first', () => {
  const result = addTodo(emptySpace(), { title: '  写文档  ' }, catalog(), 10, 't1')
  const todo = result.todo
  assert.equal(result.space.active[0]?.title, '写文档')
  assert.equal(todo.projectId, null)
  assert.equal(todo.projectName, null)
  assert.equal(todo.agentKey, null)
  assert.equal(todo.agentName, null)
  assert.equal(todo.workspaceId, null)
  assert.equal(todo.done, false)
})

test('inserts a todo after afterId and falls back to the front when the anchor is missing', () => {
  let space = addTodo(emptySpace(), { title: 'A' }, catalog(), 1, 'a').space
  space = addTodo(space, { title: 'B' }, catalog(), 2, 'b').space
  space = addTodo(space, { title: 'C' }, catalog(), 3, 'c').space
  assert.deepEqual(
    space.active.map((todo) => todo.id),
    ['c', 'b', 'a']
  )

  space = addTodo(space, { title: 'after B', afterId: 'b' }, catalog(), 4, 'd').space
  assert.deepEqual(
    space.active.map((todo) => todo.id),
    ['c', 'b', 'd', 'a']
  )

  space = addTodo(space, { title: 'after A', afterId: 'a' }, catalog(), 5, 'e').space
  assert.deepEqual(
    space.active.map((todo) => todo.id),
    ['c', 'b', 'd', 'a', 'e']
  )

  space = addTodo(space, { title: 'fallback', afterId: 'missing' }, catalog(), 6, 'f').space
  assert.deepEqual(
    space.active.map((todo) => todo.id),
    ['f', 'c', 'b', 'd', 'a', 'e']
  )
})

test('still binds a todo when a project or agent is chosen', () => {
  const result = addTodo(
    emptySpace(),
    { title: '绑定', projectId: 'p2', agentKey: 'session:a2' },
    catalog(),
    11,
    't2'
  )
  assert.equal(result.todo.projectName, 'Beta')
  assert.equal(result.todo.agentName, 'Codex')
  assert.equal(result.todo.workspaceName, 'beta-main')
})

test('updates titles and toggles done without leaving the active list', () => {
  let space = addTodo(emptySpace(), { title: '旧标题' }, catalog(), 1, 'a').space
  const updated = updateActiveTodo(space, 'a', '  新标题  ')
  space = updated.space
  assert.equal(space.active[0]?.title, '新标题')
  const done = setTodoDone(space, 'a', true, 2)
  space = done.space
  assert.equal(space.active[0]?.done, true)
  assert.equal(space.active[0]?.doneAt, 2)
  assert.equal(space.active[0]?.archived, false)
  space = setTodoDone(space, 'a', false, 3).space
  assert.equal(space.active[0]?.done, false)
  assert.equal(space.active[0]?.doneAt, null)
})

test('archives to recent, spills old archived items into chunks, and restores', () => {
  let space = addTodo(emptySpace(), { title: 'A' }, catalog(), 1, 'a').space
  space = addTodo(space, { title: 'B' }, catalog(), 2, 'b').space
  space = addTodo(space, { title: 'C' }, catalog(), 3, 'c').space
  space = reorderActiveTodos(space, ['a', 'c'])
  assert.deepEqual(
    space.active.map((todo) => todo.id),
    ['a', 'b', 'c']
  )
  const archived = archiveTodo(space, 'b', 4)
  space = archived.space
  assert.equal(archived.spill.length, 0)
  assert.equal(space.recentArchived[0]?.id, 'b')
  assert.equal(space.recentArchived[0]?.archived, true)
  assert.equal(space.recentArchived[0]?.archivedAt, 4)
  const restored = restoreRecentTodo(space, 'b')
  assert.ok(restored)
  assert.equal(restored.space.active[0]?.id, 'b')
  assert.equal(restored.todo.archived, false)
  assert.equal(restored.todo.archivedAt, null)
})

test('archives every completed todo together while preserving unfinished order', () => {
  let space = addTodo(emptySpace(), { title: 'A' }, catalog(), 1, 'a').space
  space = addTodo(space, { title: 'B' }, catalog(), 2, 'b').space
  space = addTodo(space, { title: 'C' }, catalog(), 3, 'c').space
  space = addTodo(space, { title: 'D' }, catalog(), 4, 'd').space
  space = setTodoDone(space, 'a', true, 10).space
  space = setTodoDone(space, 'c', true, 11).space

  const result = archiveCompletedTodos(space, 20)
  assert.deepEqual(
    result.space.active.map((todo) => todo.id),
    ['d', 'b']
  )
  assert.deepEqual(
    result.archived.map((todo) => todo.id),
    ['c', 'a']
  )
  assert.deepEqual(result.recentAdded.map((todo) => todo.id), ['c', 'a'])
  assert.deepEqual(
    result.space.recentArchived.map((todo) => todo.id),
    ['c', 'a']
  )
  assert.equal(result.archived.every((todo) => todo.archived && todo.archivedAt === 20), true)
  assert.equal(result.archived.every((todo) => todo.done), true)
  assert.equal(result.archived[0]?.doneAt, 11)
  assert.deepEqual(result.spillChunks, [])

  const unchanged = archiveCompletedTodos(result.space, 30)
  assert.equal(unchanged.space, result.space)
  assert.equal(unchanged.archived.length, 0)
  assert.deepEqual(unchanged.spillChunks, [])
})

test('splits a large completed batch into bounded recent and chunk groups', () => {
  const active = Array.from({ length: 330 }, (_, index) =>
    ({
      ...archivedTodo(`old-${index}`, 1000 - index),
      archived: false,
      archivedAt: null,
      done: index % 2 === 0,
      doneAt: index % 2 === 0 ? 50 : null
    })
  )
  const space: TodoSpace = { version: 2, active, recentArchived: [], archiveIndex: [] }
  const result = archiveCompletedTodos(space, 2000)
  assert.equal(result.archived.length, 165)
  assert.equal(result.space.active.length, 165)
  assert.equal(result.space.active.every((todo) => !todo.done), true)
  assert.equal(result.space.recentArchived.length, RECENT_ARCHIVED_KEEP)
  assert.equal(result.recentAdded.length, RECENT_ARCHIVED_KEEP)
  assert.deepEqual(
    result.spillChunks.map((chunk) => chunk.length),
    [ARCHIVE_CHUNK_SIZE, 165 - RECENT_ARCHIVED_KEEP - ARCHIVE_CHUNK_SIZE]
  )
  assert.equal(result.spillChunks[0]?.[0]?.id, result.archived[RECENT_ARCHIVED_KEEP]?.id)
  assert.equal(
    result.spillChunks.flat().every((todo) => todo.archived && todo.archivedAt === 2000),
    true
  )
  assert.equal(
    result.space.recentArchived.length + result.spillChunks.flat().length,
    165
  )
  const restored = restoreRecentTodo(result.space, result.space.recentArchived[0]!.id)
  assert.ok(restored)
  assert.equal(restored.space.active[0]?.id, result.space.recentArchived[0]?.id)
})

test('keeps recent archived items bounded and spills a full chunk at once', () => {
  let space = addTodo(emptySpace(), { title: 'new', projectId: 'p1' }, catalog(), 1, 'new').space
  space = {
    ...space,
    recentArchived: Array.from({ length: RECENT_ARCHIVED_KEEP + ARCHIVE_CHUNK_SIZE - 1 }, (_, i) =>
      archivedTodo(`old-${i}`, 1000 - i)
    )
  }
  const result = archiveTodo(space, 'new', 2000)
  assert.equal(result.spill.length, ARCHIVE_CHUNK_SIZE)
  assert.equal(result.space.recentArchived.length, RECENT_ARCHIVED_KEEP)
  assert.equal(result.space.recentArchived[0]?.id, 'new')
  assert.equal(result.spill.at(-1)?.id, `old-${RECENT_ARCHIVED_KEEP + ARCHIVE_CHUNK_SIZE - 2}`)
})

test('reorders active todos and preserves filtered out items', () => {
  let space = addTodo(emptySpace(), { title: 'A', projectId: 'p1' }, catalog(), 1, 'a').space
  space = addTodo(space, { title: 'B', projectId: 'p2' }, catalog(), 2, 'b').space
  space = addTodo(space, { title: 'C', projectId: 'p1' }, catalog(), 3, 'c').space
  space = reorderActiveTodos(space, ['c', 'a'])
  assert.deepEqual(
    space.active.map((todo) => todo.id),
    ['c', 'b', 'a']
  )
})

test('updates titles in a list and rejects blank titles', () => {
  const todos = [archivedTodo('a', 1)]
  const result = updateTodoInList(todos, 'a', '  改了  ')
  assert.equal(result.todo.title, '改了')
  let failed = false
  try {
    updateTodoInList(todos, 'a', '   ')
  } catch (error) {
    failed = true
    assert.equal(error instanceof Error ? error.message : String(error), '待办内容不能为空')
  }
  assert.equal(failed, true)
})

test('splits legacy v1 storage into active and archived groups', () => {
  const legacy = {
    version: 1,
    todos: [
      { id: 'a', title: 'A', archived: false },
      { id: 'b', title: 'B', archived: true, archivedAt: 5 },
      { title: 'broken' }
    ]
  }
  const groups = legacyGroups(legacy)
  assert.ok(groups)
  assert.deepEqual(
    groups.active.map((todo) => todo.id),
    ['a']
  )
  assert.deepEqual(
    groups.archived.map((todo) => todo.id),
    ['b']
  )
})

test('normalizes v2 spaces and chunks, dropping broken rows and duplicates', () => {
  const space: TodoSpace = normalizeSpace({
    version: 2,
    active: [{ id: 'ok', title: 'Keep' }, { id: 'ok', title: 'Dup' }, { title: 'no-id' }, null],
    recentArchived: [{ id: 'r', title: 'R', archived: true, archivedAt: 3 }],
    archiveIndex: [{ key: 'k1', count: 2, projectIds: ['p1', 'p1', 3], agentKeys: ['a'] }]
  })
  assert.equal(space.active.length, 1)
  assert.equal(space.active[0]?.done, false)
  assert.equal(space.recentArchived[0]?.archivedAt, 3)
  assert.equal(space.archiveIndex[0]?.count, 2)
  assert.deepEqual(space.archiveIndex[0]?.projectIds, ['p1'])
  const chunk = normalizeChunk({ version: 1, todos: [{ id: 'x', title: 'X' }, { id: 'x', title: 'Y' }] })
  assert.equal(chunk.length, 1)
  assert.equal(chunk[0]?.title, 'X')
})

test('builds chunk metadata and matches archive filters', () => {
  const todos = [
    { ...archivedTodo('a', 10, 'p1'), agentKey: 'session:1' },
    { ...archivedTodo('b', 20, 'p2'), agentKey: 'session:2' }
  ]
  const meta = makeChunkMeta('k', todos, 100)
  assert.equal(meta.count, 2)
  assert.equal(meta.newestAt, 20)
  assert.equal(meta.oldestAt, 10)
  assert.deepEqual(meta.projectIds, ['p1', 'p2'])
  assert.equal(metaMatchesFilter(meta, 'p1', null), true)
  assert.equal(metaMatchesFilter(meta, null, 'session:2'), true)
  assert.equal(metaMatchesFilter(meta, 'p3', null), false)
  assert.equal(matchesArchiveFilter(todos[1]!, 'p2', 'session:2'), true)
  assert.equal(matchesArchiveFilter(todos[1]!, 'p1', null), false)
  assert.equal(archiveTotal({ ...emptySpace(), recentArchived: [todos[0]!], archiveIndex: [meta] }), 3)
})

test('picks a clipboard command and skips writes during plugin tests', () => {
  assert.deepEqual(clipboardCommand('darwin'), { cmd: 'pbcopy', args: [] })
  assert.equal(clipboardWritesEnabled(), false)
})
