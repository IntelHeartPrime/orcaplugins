import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { ARCHIVE_CHUNK_SIZE, RECENT_ARCHIVED_KEEP, makeChunkMeta } from './store'
import type { Todo, TodoSpace } from './types'
import * as main from './worker'

const hostResults = {
  'project.list': {
    projects: [{ id: 'p1', name: 'Alpha', kind: 'git', hostId: 'local', path: '/alpha' }],
    truncated: false
  },
  'workspace.list': {
    workspaces: [
      {
        id: 'w1',
        kind: 'worktree',
        name: 'alpha-main',
        project: 'Alpha',
        projectId: 'p1',
        path: '/alpha',
        branch: 'main',
        hostId: 'local'
      }
    ],
    truncated: false
  },
  'workspace.readContext': {
    workspaceId: 'w1',
    branch: 'main',
    displayName: 'alpha-main',
    terminals: [{ id: 'term-1', title: 'Claude' }]
  },
  'agents.list': {
    agents: [
      {
        terminalId: 'term-1',
        title: 'Claude',
        agent: 'claude',
        state: 'working',
        stateStartedAt: 1,
        sessionId: 'sess-1'
      }
    ]
  },
  'terminal.sendText': { accepted: true }
}

function makeTodo(id: string, overrides: Partial<Todo> = {}): Todo {
  return {
    id,
    title: id,
    done: false,
    doneAt: null,
    archived: false,
    createdAt: 1,
    archivedAt: null,
    projectId: null,
    projectName: null,
    workspaceId: null,
    workspaceName: null,
    agentKey: null,
    agentName: null,
    agentKind: null,
    ...overrides
  }
}

function archivedTodo(id: string, overrides: Partial<Todo> = {}): Todo {
  return makeTodo(id, { archived: true, archivedAt: 100, ...overrides })
}

test('stores an unbound todo, publishes deltas, and flushes v2 storage on deactivate', async () => {
  const host = mockHost({ results: hostResults })
  const worker = await mountWorker(main, { host })
  const added = await worker.request('space.add', { title: '跨项目待办' })
  const todo = added.activeUpsert?.[0]
  assert.ok(todo)
  assert.equal(todo.title, '跨项目待办')
  assert.equal(todo.projectName, null)
  assert.equal(todo.agentName, null)
  assert.equal(added.archiveTotal, 0)
  assert.equal(worker.posts.at(-1)?.event, 'space.delta')

  const archived = await worker.request('space.archive', { id: todo.id })
  assert.deepEqual(archived.activeRemoveIds, [todo.id])
  assert.equal(archived.archiveUpsert?.[0]?.archived, true)
  assert.equal(archived.archiveTotal, 1)

  const snapshot = await worker.request('space.get')
  assert.equal(snapshot.todos.length, 0)
  assert.equal(snapshot.archiveTotal, 1)
  assert.equal(snapshot.catalog.agents[0]?.key, 'session:sess-1')
  assert.equal(snapshot.catalog.agents[0]?.terminalId, 'term-1')

  const restored = await worker.request('space.restore', { id: todo.id })
  assert.equal(restored.activeUpsert?.[0]?.archived, false)
  assert.deepEqual(restored.archiveRemoveIds, [todo.id])
  assert.equal(restored.archiveTotal, 0)

  assert.equal(worker.host.data().storage.todospace, undefined)
  await worker.deactivate()
  const stored = worker.host.data().storage.todospace as TodoSpace
  assert.equal(stored.version, 2)
  assert.equal(stored.active.length, 1)
  assert.equal(stored.active[0]?.title, '跨项目待办')
  assert.equal(stored.recentArchived.length, 0)
  assert.deepEqual(worker.refusals, [])
})

test('inserts a todo after a chosen todo and publishes the resulting order', async () => {
  const host = mockHost({ results: hostResults })
  const worker = await mountWorker(main, { host })
  const first = await worker.request('space.add', { title: 'A' })
  const firstId = first.activeUpsert![0]!.id
  const second = await worker.request('space.add', { title: 'B' })
  const secondId = second.activeUpsert![0]!.id

  const inserted = await worker.request('space.add', { title: 'C', afterId: firstId })
  const insertedId = inserted.activeUpsert![0]!.id
  assert.deepEqual(inserted.activeOrder, [secondId, firstId, insertedId])
  assert.deepEqual(worker.posts.at(-1)?.payload, inserted)

  const snapshot = await worker.request('space.get')
  assert.deepEqual(
    snapshot.todos.map((todo) => todo.id),
    [secondId, firstId, insertedId]
  )
  await worker.deactivate()
})

test('updates a todo, toggles done, and inserts its title into the current chat', async () => {
  const host = mockHost({ results: hostResults })
  const worker = await mountWorker(main, { host })
  const added = await worker.request('space.add', { title: '旧标题' })
  const id = added.activeUpsert![0]!.id

  const updated = await worker.request('space.update', { id, title: '新标题' })
  assert.equal(updated.activeUpsert?.[0]?.title, '新标题')

  const done = await worker.request('space.setDone', { id, done: true })
  assert.equal(done.activeUpsert?.[0]?.done, true)
  assert.equal(done.activeUpsert?.[0]?.archived, false)

  const inserted = await worker.request('space.insertToChat', { id })
  assert.equal(inserted.copied, undefined)
  assert.deepEqual(host.callsOf('terminal.sendText'), [
    { terminalId: 'term-1', text: '新标题', enter: false }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('refuses to insert into a chat agent that has no terminal', async () => {
  const host = mockHost({
    results: {
      ...hostResults,
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'main',
        displayName: 'alpha-main',
        terminals: []
      },
      'agents.list': {
        agents: [
          {
            terminalId: null,
            title: 'Grok',
            agent: 'grok',
            state: 'working',
            stateStartedAt: 1,
            sessionId: 'chat-1'
          }
        ]
      }
    },
    storage: {
      todospace: {
        version: 1,
        todos: [makeTodo('a', { title: '发给聊天' })]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  let failed = false
  try {
    await worker.request('space.insertToChat', { id: 'a' })
  } catch (error) {
    failed = true
    assert.equal(
      error instanceof Error ? error.message : String(error),
      '当前是聊天对话，无法直接写入输入框'
    )
  }
  assert.equal(failed, true)
  assert.deepEqual(host.callsOf('terminal.sendText'), [])
  await worker.deactivate()
})

test('refuses to insert when there is no current chat', async () => {
  const host = mockHost({
    results: {
      ...hostResults,
      'workspace.readContext': null,
      'agents.list': { agents: [] }
    },
    storage: {
      todospace: {
        version: 1,
        todos: [makeTodo('a', { title: '发给对话' })]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  let failed = false
  try {
    await worker.request('space.insertToChat', { id: 'a' })
  } catch (error) {
    failed = true
    assert.equal(
      error instanceof Error ? error.message : String(error),
      '当前没有可写入的对话'
    )
  }
  assert.equal(failed, true)
  assert.deepEqual(host.callsOf('terminal.sendText'), [])
  await worker.deactivate()
})

test('migrates legacy v1 todos, keeping recent archived items hot and chunking older ones', async () => {
  const active = [makeTodo('active-1', { title: '活动 1' }), makeTodo('active-2', { title: '活动 2' })]
  const archived = Array.from({ length: 160 }, (_, index) =>
    archivedTodo(`arch-${index}`, { archivedAt: 1000 - index })
  )
  const host = mockHost({
    results: hostResults,
    storage: {
      todospace: {
        version: 1,
        todos: [...active, ...archived]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const snapshot = await worker.request('space.get')
  assert.deepEqual(
    snapshot.todos.map((todo) => todo.id),
    ['active-1', 'active-2']
  )
  assert.equal(snapshot.archiveTotal, 160)

  const stored = host.data().storage.todospace as TodoSpace
  assert.equal(stored.version, 2)
  assert.equal(stored.active.length, 2)
  assert.equal(stored.recentArchived.length, RECENT_ARCHIVED_KEEP)
  assert.equal(stored.archiveIndex.length, 2)
  assert.equal(stored.archiveIndex[0]?.count, ARCHIVE_CHUNK_SIZE)
  assert.equal(stored.archiveIndex[1]?.count, 10)

  const collected: string[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    const page = await worker.request('space.archive.page', { cursor, limit: 40 })
    pages += 1
    collected.push(...page.items.map((todo) => todo.id))
    assert.equal(page.archiveTotal, 160)
    cursor = page.nextCursor
    assert.equal(page.hasMore, cursor !== null)
  } while (cursor && pages < 10)
  assert.equal(pages, 4)
  assert.equal(collected.length, 160)
  assert.equal(new Set(collected).size, 160)
  assert.equal(collected[0], 'arch-0')
  assert.equal(collected[159], 'arch-159')
  await worker.deactivate()
})

test('pages archives lazily across recent and chunk keys, and filters chunks', async () => {
  const recent = [
    archivedTodo('r1', { projectId: 'p1', projectName: 'Alpha', archivedAt: 500 }),
    archivedTodo('r2', { projectId: 'p1', projectName: 'Alpha', archivedAt: 499 })
  ]
  const k1Todos = [
    archivedTodo('c1', { projectId: 'p1', projectName: 'Alpha', archivedAt: 300 }),
    archivedTodo('c2', { projectId: 'p1', projectName: 'Alpha', archivedAt: 299 })
  ]
  const k2Todos = [
    archivedTodo('c3', {
      projectId: 'p2',
      projectName: 'Beta',
      agentKey: 'session:2',
      agentName: 'Codex',
      archivedAt: 100
    })
  ]
  const space: TodoSpace = {
    version: 2,
    active: [],
    recentArchived: recent,
    archiveIndex: [makeChunkMeta('k1', k1Todos, 1), makeChunkMeta('k2', k2Todos, 1)]
  }
  const host = mockHost({
    results: hostResults,
    storage: {
      todospace: space,
      k1: { version: 1, todos: k1Todos },
      k2: { version: 1, todos: k2Todos }
    }
  })
  const worker = await mountWorker(main, { host })

  const first = await worker.request('space.archive.page', { cursor: null, limit: 2 })
  assert.deepEqual(
    first.items.map((todo) => todo.id),
    ['r1', 'r2']
  )
  assert.equal(first.hasMore, true)
  assert.ok(first.nextCursor)
  const second = await worker.request('space.archive.page', { cursor: first.nextCursor, limit: 2 })
  assert.deepEqual(
    second.items.map((todo) => todo.id),
    ['c1', 'c2']
  )
  assert.equal(second.hasMore, true)
  assert.ok(second.nextCursor)
  const third = await worker.request('space.archive.page', { cursor: second.nextCursor, limit: 2 })
  assert.deepEqual(
    third.items.map((todo) => todo.id),
    ['c3']
  )
  assert.equal(third.hasMore, false)
  assert.equal(third.nextCursor, null)

  const filtered = await worker.request('space.archive.page', {
    cursor: null,
    limit: 10,
    projectId: 'p2'
  })
  assert.deepEqual(
    filtered.items.map((todo) => todo.id),
    ['c3']
  )
  assert.equal(filtered.hasMore, false)
  const byAgent = await worker.request('space.archive.page', {
    cursor: null,
    limit: 10,
    agentKey: 'session:2'
  })
  assert.deepEqual(
    byAgent.items.map((todo) => todo.id),
    ['c3']
  )

  let invalid = false
  try {
    await worker.request('space.archive.page', { cursor: 'bad', limit: 10 })
  } catch (error) {
    invalid = true
    assert.equal(error instanceof Error ? error.message : String(error), '分页游标无效')
  }
  assert.equal(invalid, true)
  await worker.deactivate()
})

test('keeps archive pagination stable after a previously loaded item is restored', async () => {
  const recent = ['r1', 'r2', 'r3', 'r4'].map((id, index) =>
    archivedTodo(id, { archivedAt: 100 - index })
  )
  const space: TodoSpace = {
    version: 2,
    active: [],
    recentArchived: recent,
    archiveIndex: []
  }
  const host = mockHost({ results: hostResults, storage: { todospace: space } })
  const worker = await mountWorker(main, { host })
  const first = await worker.request('space.archive.page', { cursor: null, limit: 2 })
  assert.deepEqual(
    first.items.map((todo) => todo.id),
    ['r1', 'r2']
  )
  await worker.request('space.restore', { id: 'r1' })
  const second = await worker.request('space.archive.page', {
    cursor: first.nextCursor,
    limit: 2
  })
  assert.deepEqual(
    second.items.map((todo) => todo.id),
    ['r3', 'r4']
  )
  assert.equal(second.hasMore, false)
  await worker.deactivate()
})

test('edits and restores archived todos stored in chunk keys', async () => {
  const chunkTodos = [
    archivedTodo('c1', { title: '一', archivedAt: 20 }),
    archivedTodo('c2', { title: '二', archivedAt: 10 })
  ]
  const space: TodoSpace = {
    version: 2,
    active: [],
    recentArchived: [],
    archiveIndex: [makeChunkMeta('k1', chunkTodos, 1)]
  }
  const host = mockHost({
    results: hostResults,
    storage: {
      todospace: space,
      k1: { version: 1, todos: chunkTodos }
    }
  })
  const worker = await mountWorker(main, { host })

  const updated = await worker.request('space.update', { id: 'c2', title: '二改' })
  assert.equal(updated.archiveUpsert?.[0]?.title, '二改')
  const chunkAfterEdit = host.data().storage.k1 as { todos: Todo[] }
  assert.equal(chunkAfterEdit.todos.find((todo) => todo.id === 'c2')?.title, '二改')

  const restored = await worker.request('space.restore', { id: 'c1' })
  assert.equal(restored.activeUpsert?.[0]?.archived, false)
  assert.deepEqual(restored.archiveRemoveIds, ['c1'])
  assert.equal(restored.archiveTotal, 1)

  const second = await worker.request('space.restore', { id: 'c2' })
  assert.deepEqual(second.activeUpsert?.[0]?.title, '二改')
  assert.equal(second.archiveTotal, 0)

  const snapshot = await worker.request('space.get')
  assert.equal(snapshot.todos.length, 2)
  assert.equal(snapshot.archiveTotal, 0)
  await worker.deactivate()
  const stored = host.data().storage.todospace as TodoSpace
  assert.equal(stored.archiveIndex.length, 0)
  assert.equal(host.data().storage.k1, undefined)
})

test('spills recent archived todos into a new chunk and persists its index', async () => {
  const recent = Array.from({ length: RECENT_ARCHIVED_KEEP + ARCHIVE_CHUNK_SIZE - 1 }, (_, i) =>
    archivedTodo(`old-${i}`, { archivedAt: 1000 - i })
  )
  const active = [makeTodo('new', { title: '新的' })]
  const space: TodoSpace = {
    version: 2,
    active,
    recentArchived: recent,
    archiveIndex: []
  }
  const host = mockHost({
    results: hostResults,
    storage: { todospace: space }
  })
  const worker = await mountWorker(main, { host })
  const delta = await worker.request('space.archive', { id: 'new' })
  assert.equal(delta.archiveTotal, RECENT_ARCHIVED_KEEP + ARCHIVE_CHUNK_SIZE)

  const stored = host.data().storage.todospace as TodoSpace
  assert.equal(stored.recentArchived.length, RECENT_ARCHIVED_KEEP)
  assert.equal(stored.archiveIndex.length, 1)
  const meta = stored.archiveIndex[0]!
  assert.equal(meta.count, ARCHIVE_CHUNK_SIZE)
  const chunk = host.data().storage[meta.key] as { todos: Todo[] }
  assert.equal(chunk.todos.length, ARCHIVE_CHUNK_SIZE)

  const page = await worker.request('space.archive.page', { cursor: null, limit: 60 })
  assert.equal(page.items.length, 60)
  assert.equal(page.items[0]?.id, 'new')
  assert.equal(page.hasMore, true)
  const collected: string[] = []
  let cursor: string | null = null
  do {
    const next = await worker.request('space.archive.page', { cursor, limit: 100 })
    if (!cursor) collected.push(...next.items.map((todo) => todo.id))
    else collected.push(...next.items.map((todo) => todo.id))
    cursor = next.nextCursor
  } while (cursor)
  assert.equal(new Set(collected).size, RECENT_ARCHIVED_KEEP + ARCHIVE_CHUNK_SIZE)
  await worker.deactivate()
})

test('archives all completed todos in one request and publishes a single delta', async () => {
  const active = [
    makeTodo('a', { title: 'A', done: true, doneAt: 11 }),
    makeTodo('b', { title: 'B' }),
    makeTodo('c', { title: 'C', done: true, doneAt: 13 }),
    makeTodo('d', { title: 'D' })
  ]
  const host = mockHost({
    results: hostResults,
    storage: {
      todospace: { version: 2, active, recentArchived: [], archiveIndex: [] }
    }
  })
  const worker = await mountWorker(main, { host })
  const delta = await worker.request('space.archiveCompleted', {})
  assert.deepEqual(delta.activeRemoveIds, ['a', 'c'])
  assert.deepEqual(
    delta.archiveUpsert?.map((todo) => todo.id),
    ['a', 'c']
  )
  assert.equal(delta.archiveReset, true)
  assert.equal(delta.archivedCount, 2)
  assert.equal(delta.archiveTotal, 2)
  assert.equal(worker.posts.length, 1)
  assert.deepEqual(worker.posts[0]?.payload, delta)

  const snapshot = await worker.request('space.get')
  assert.deepEqual(
    snapshot.todos.map((todo) => todo.id),
    ['b', 'd']
  )
  assert.equal(snapshot.archiveTotal, 2)
  const page = await worker.request('space.archive.page', { cursor: null, limit: 10 })
  assert.deepEqual(
    page.items.map((todo) => todo.id),
    ['a', 'c']
  )
  assert.equal(page.items.every((todo) => todo.archived && todo.done), true)

  const restored = await worker.request('space.restore', { id: 'a' })
  assert.equal(restored.activeUpsert?.[0]?.id, 'a')
  assert.equal(restored.archiveTotal, 1)
  await worker.deactivate()
})

test('does not write or publish when no active todo is completed', async () => {
  const host = mockHost({
    results: hostResults,
    storage: {
      todospace: {
        version: 2,
        active: [makeTodo('a'), makeTodo('b')],
        recentArchived: [],
        archiveIndex: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const delta = await worker.request('space.archiveCompleted', {})
  assert.equal(delta.archivedCount, 0)
  assert.equal(delta.archiveReset, false)
  assert.deepEqual(delta.activeRemoveIds, [])
  assert.equal(worker.posts.length, 0)
  assert.equal(host.callsOf('storage.set').length, 0)
  await worker.deactivate()
  assert.equal(host.callsOf('storage.set').length, 0)
})

test('persists a large completed batch across cold chunks and pages it back in order', async () => {
  const active = Array.from({ length: 260 }, (_, index) =>
    makeTodo(`done-${index}`, { done: true, doneAt: 100 + index })
  )
  active.push(makeTodo('open', { title: 'open' }))
  const host = mockHost({
    results: hostResults,
    storage: {
      todospace: { version: 2, active, recentArchived: [], archiveIndex: [] }
    }
  })
  const worker = await mountWorker(main, { host })
  const delta = await worker.request('space.archiveCompleted', {})
  assert.equal(delta.archivedCount, 260)
  assert.equal(delta.archiveUpsert?.length, RECENT_ARCHIVED_KEEP)
  assert.equal(delta.archiveTotal, 260)

  const stored = host.data().storage.todospace as TodoSpace
  assert.equal(stored.active.length, 1)
  assert.equal(stored.recentArchived.length, RECENT_ARCHIVED_KEEP)
  assert.deepEqual(
    stored.archiveIndex.map((meta) => meta.count),
    [ARCHIVE_CHUNK_SIZE, ARCHIVE_CHUNK_SIZE, 260 - RECENT_ARCHIVED_KEEP - 2 * ARCHIVE_CHUNK_SIZE]
  )

  const collected: string[] = []
  let cursor: string | null = null
  do {
    const page = await worker.request('space.archive.page', { cursor, limit: 100 })
    collected.push(...page.items.map((todo) => todo.id))
    cursor = page.nextCursor
  } while (cursor)
  assert.equal(collected.length, 260)
  assert.equal(new Set(collected).size, 260)
  assert.equal(collected[0], 'done-0')
  assert.equal(collected[259], 'done-259')

  const restored = await worker.request('space.restore', { id: 'done-259' })
  assert.equal(restored.activeUpsert?.[0]?.id, 'done-259')
  assert.equal(restored.archiveTotal, 259)
  await worker.deactivate()
})

test('reorders active todos and refuses archived drag sorting', async () => {
  const host = mockHost({
    results: hostResults,
    storage: {
      todospace: {
        version: 2,
        active: [
          makeTodo('a', { title: 'A', createdAt: 1 }),
          makeTodo('b', { title: 'B', createdAt: 2 })
        ],
        recentArchived: [],
        archiveIndex: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const next = await worker.request('space.reorder', { archived: false, ids: ['b', 'a'] })
  assert.deepEqual(next.activeOrder, ['b', 'a'])
  const snapshot = await worker.request('space.get')
  assert.deepEqual(
    snapshot.todos.map((todo) => todo.id),
    ['b', 'a']
  )
  let refused = false
  try {
    await worker.request('space.reorder', { archived: true, ids: ['a'] })
  } catch (error) {
    refused = true
    assert.equal(error instanceof Error ? error.message : String(error), '归档列表不支持拖拽排序')
  }
  assert.equal(refused, true)
  await worker.deactivate()
})

test('workspace events only refresh catalog and never post todo deltas', async () => {
  const host = mockHost({ results: hostResults })
  const worker = await mountWorker(main, { host })
  await worker.request('space.get')
  const before = worker.posts.length
  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'w1',
      branch: 'main',
      displayName: 'alpha-main',
      terminals: [{ id: 'term-1', title: 'Claude' }]
    }
  })
  await new Promise((resolve) => setTimeout(resolve, 260))
  const posted = worker.posts.slice(before)
  assert.equal(posted.length, 1)
  assert.equal(posted[0]?.event, 'catalog.changed')
  const payload = posted[0]?.payload as { agents?: unknown[]; todos?: unknown }
  assert.equal(Array.isArray(payload.agents), true)
  assert.equal(payload.todos, undefined)
  await worker.deactivate()
})

test('keeps the active space in memory without rereading storage on every request', async () => {
  const host = mockHost({ results: hostResults })
  const worker = await mountWorker(main, { host })
  await worker.request('space.get')
  const before = host.callsOf('storage.get').length
  await worker.request('space.add', { title: '一' })
  await worker.request('space.add', { title: '二' })
  const snapshot = await worker.request('space.get')
  assert.equal(snapshot.todos.length, 2)
  const after = host.callsOf('storage.get').length
  assert.equal(after, before)
  await worker.deactivate()
})
