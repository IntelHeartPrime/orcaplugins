const ALL = '__all__'
const CURRENT = '__current__'
const NONE = '__none__'
const DRAFT_ID = '__draft__'

const PAGE_SIZE = 50
const ROW_GAP = 2
const OVERSCAN = 6

const state = {
  tab: 'active',
  active: [],
  archiveItems: [],
  archiveTotal: 0,
  archiveCursor: null,
  archiveHasMore: false,
  archiveLoaded: false,
  archiveLoading: false,
  archiveLoadingMore: false,
  archiveError: '',
  catalog: {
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
  },
  filterProject: ALL,
  filterAgent: ALL,
  draft: null,
  draftSaving: false,
  archivingCompleted: false,
  dragId: null,
  editingId: null,
  editingTitle: ''
}

const els = {
  scope: document.getElementById('scope'),
  count: document.getElementById('count'),
  countArchive: document.getElementById('count-archive'),
  tabActive: document.getElementById('tab-active'),
  tabArchive: document.getElementById('tab-archive'),
  filterToggle: document.getElementById('filter-toggle'),
  filterPanel: document.getElementById('filter-panel'),
  filterBadge: document.getElementById('filter-badge'),
  filterProject: document.getElementById('filter-project'),
  filterAgent: document.getElementById('filter-agent'),
  status: document.getElementById('status'),
  viewport: document.getElementById('list-viewport'),
  list: document.getElementById('list'),
  empty: document.getElementById('empty'),
  addBar: document.getElementById('add-bar'),
  activeFooter: document.getElementById('active-footer'),
  archiveCompleted: document.getElementById('archive-completed'),
  archiveCompletedLabel: document.getElementById('archive-completed-label'),
  archiveCompletedCount: document.getElementById('archive-completed-count'),
  footer: document.getElementById('archive-footer'),
  archiveInfo: document.getElementById('archive-info'),
  archiveMore: document.getElementById('archive-more')
}

const heightCache = new Map()
const scrollMemory = { active: 0, archive: 0 }
let virtual = { items: [], offsets: [], heights: [], total: 0, width: 0 }
let lastRange = { start: -1, end: -1 }
let scrollRaf = 0
let measureScheduled = false
let shouldFocusEdit = false
let shouldFocusDraft = false
let archiveSeq = 0
let statusTimer = 0

function showStatus(message, isError, autoHide) {
  if (statusTimer) clearTimeout(statusTimer)
  statusTimer = 0
  els.status.hidden = !message
  els.status.textContent = message || ''
  els.status.classList.toggle('is-error', Boolean(isError))
  if (message && autoHide) {
    statusTimer = setTimeout(() => {
      statusTimer = 0
      if (els.status.textContent === message) showStatus('')
    }, 3500)
  }
}

function option(value, label) {
  const node = document.createElement('option')
  node.value = value
  node.textContent = label
  return node
}

function setSelect(select, items, selected) {
  select.replaceChildren(...items)
  if ([...select.options].some((item) => item.value === selected)) select.value = selected
  else select.value = items[0]?.value ?? ALL
  return select.value
}

function currentLabel() {
  const current = state.catalog.current
  const project = current.projectName || current.workspaceName || '未聚焦项目'
  const agent = current.agentName || current.agentKind || '未聚焦 Agent'
  return `当前 ${project} · ${agent}。新建默认不绑定；加入对话时终端直接插入，聊天会复制标题。`
}

function currentSummary() {
  const current = state.catalog.current
  const project = current.projectName || current.workspaceName || '未聚焦项目'
  const agent = current.agentName || current.agentKind || '未聚焦 Agent'
  return `当前 ${project} · ${agent}`
}

function hasArchiveFilter() {
  return state.filterProject !== ALL || state.filterAgent !== ALL
}

function matchesArchiveFilter(todo) {
  if (state.filterProject !== ALL && todo.projectId !== state.filterProject) return false
  if (state.filterAgent !== ALL && todo.agentKey !== state.filterAgent) return false
  return true
}

function filteredActive() {
  return state.active.filter((todo) => {
    if (state.filterProject !== ALL && todo.projectId !== state.filterProject) return false
    if (state.filterAgent !== ALL && todo.agentKey !== state.filterAgent) return false
    return true
  })
}

function completedCount() {
  return state.active.reduce((count, todo) => count + (todo.done ? 1 : 0), 0)
}

function archiveCompletedDisabledReason(count) {
  if (state.archivingCompleted) return ''
  if (state.draft) return '请先保存或取消当前草稿'
  if (state.editingId) return '请先保存或取消当前编辑'
  if (count === 0) return '没有已完成的待办'
  if (hasArchiveFilter()) return `将归档全部 ${count} 条已完成待办，不受当前筛选影响`
  return `归档全部 ${count} 条已完成待办`
}

function renderActiveFooter() {
  const isActive = state.tab === 'active'
  els.activeFooter.hidden = !isActive
  if (!isActive) return
  const count = completedCount()
  const pending = state.archivingCompleted
  const disabled = pending || count === 0 || Boolean(state.draft) || Boolean(state.editingId)
  const reason = archiveCompletedDisabledReason(count)
  els.archiveCompleted.disabled = disabled
  els.archiveCompleted.setAttribute('aria-busy', String(pending))
  els.archiveCompleted.setAttribute(
    'aria-label',
    pending ? '正在归档已完成待办' : `归档已完成：${reason}`
  )
  els.archiveCompleted.title = pending ? '正在归档已完成待办' : reason
  els.archiveCompletedLabel.textContent = pending ? '归档中…' : '归档已完成'
  els.archiveCompletedCount.textContent = String(count)
}

function fillFilterSelects() {
  state.filterProject = setSelect(
    els.filterProject,
    [
      option(ALL, '全部项目'),
      ...state.catalog.projects.map((project) => option(project.id, project.name))
    ],
    state.filterProject
  )
  state.filterAgent = setSelect(
    els.filterAgent,
    [
      option(ALL, '全部 Agent'),
      ...state.catalog.agents.map((agent) =>
        option(agent.key, `${agent.title}${agent.projectName ? ` · ${agent.projectName}` : ''}`)
      )
    ],
    state.filterAgent
  )
}

function draftProjectId(projectValue) {
  if (projectValue === CURRENT) return state.catalog.current.projectId
  if (projectValue === NONE) return null
  return projectValue
}

function fillDraftProjectSelect(select, selected) {
  const items = [
    option(NONE, '＋ 关联项目'),
    option(CURRENT, '当前项目'),
    ...state.catalog.projects.map((project) => option(project.id, project.name))
  ]
  select.replaceChildren(...items)
  const next = [...select.options].some((item) => item.value === selected) ? selected : NONE
  select.value = next
  select.classList.toggle('is-set', next !== NONE)
  return next
}

function fillDraftAgentSelect(select, projectValue, selected) {
  const projectId = draftProjectId(projectValue)
  const agents = state.catalog.agents.filter((agent) => !projectId || agent.projectId === projectId)
  const items = [
    option(NONE, '＋ 关联 Agent'),
    option(CURRENT, '当前 Agent'),
    ...agents.map((agent) => option(agent.key, agent.title))
  ]
  select.replaceChildren(...items)
  const next = [...select.options].some((item) => item.value === selected) ? selected : NONE
  select.value = next
  select.classList.toggle('is-set', next !== NONE)
  return next
}

function fillAllSelects() {
  fillFilterSelects()
}

function chip(text, kind) {
  const node = document.createElement('span')
  node.className = kind ? `chip chip-${kind}` : 'chip'
  node.textContent = text
  return node
}

function actionButton(label, action, id, className) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.className = `action-btn${className ? ` ${className}` : ''}`
  button.dataset.action = action
  button.dataset.id = id
  return button
}

function findLoadedTodo(id) {
  return state.active.find((todo) => todo.id === id) ?? state.archiveItems.find((todo) => todo.id === id) ?? null
}

function captureEditingDraft() {
  if (!state.editingId) return
  const input = els.list.querySelector('.edit-input')
  if (input) state.editingTitle = input.value
}

function heightKey(todo) {
  if (todo.__draft) return `${DRAFT_ID}|draft`
  if (state.editingId === todo.id) return `${todo.id}|edit`
  return `${todo.id}|${todo.archived ? 'archive' : 'active'}`
}

function hasMeta(todo) {
  return Boolean(todo.projectName || todo.agentName || todo.agentKind || todo.workspaceName)
}

function estimatedHeight(todo) {
  if (todo.__draft) return 96
  if (state.editingId === todo.id) return hasMeta(todo) ? 108 : 84
  return hasMeta(todo) ? 63 : 42
}

function getCachedHeight(todo, width) {
  const cached = heightCache.get(heightKey(todo))
  if (cached && cached.width === width) return cached.height
  return estimatedHeight(todo)
}

function buildLayout(items) {
  const width = els.viewport.clientWidth || 320
  const offsets = new Array(items.length)
  const heights = new Array(items.length)
  let total = 0
  for (let index = 0; index < items.length; index += 1) {
    offsets[index] = total
    const height = getCachedHeight(items[index], width)
    heights[index] = height
    total += height + ROW_GAP
  }
  if (items.length > 0) total = Math.max(0, total - ROW_GAP)
  virtual = { items, offsets, heights, total, width }
  els.list.style.height = `${total}px`
}

function findIndexAt(y) {
  const offsets = virtual.offsets
  if (offsets.length === 0) return 0
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (offsets[mid] <= y) low = mid
    else high = mid - 1
  }
  return low
}

function createDraftElement(todo, index) {
  const item = document.createElement('li')
  item.className = 'item is-draft'
  item.dataset.id = DRAFT_ID
  item.dataset.index = String(index)
  item.style.top = `${virtual.offsets[index] ?? 0}px`
  item.draggable = false

  const gutter = document.createElement('span')
  gutter.className = 'draft-gutter'
  gutter.setAttribute('aria-hidden', 'true')

  const marker = document.createElement('span')
  marker.className = 'draft-marker'
  marker.textContent = '＋'
  marker.setAttribute('aria-hidden', 'true')

  const body = document.createElement('div')
  body.className = 'body'

  const input = document.createElement('input')
  input.className = 'draft-input'
  input.type = 'text'
  input.maxLength = 200
  input.placeholder = '记下要做的事，回车保存…'
  input.autocomplete = 'off'
  input.value = state.draft.title
  input.setAttribute('aria-label', '新待办内容')

  const fields = document.createElement('div')
  fields.className = 'draft-fields'

  const projectSelect = document.createElement('select')
  projectSelect.className = 'draft-select'
  projectSelect.dataset.draftField = 'project'
  projectSelect.setAttribute('aria-label', '关联项目')
  state.draft.projectId = fillDraftProjectSelect(projectSelect, state.draft.projectId)

  const agentSelect = document.createElement('select')
  agentSelect.className = 'draft-select'
  agentSelect.dataset.draftField = 'agent'
  agentSelect.setAttribute('aria-label', '关联 Agent')
  state.draft.agentKey = fillDraftAgentSelect(agentSelect, state.draft.projectId, state.draft.agentKey)

  const actions = document.createElement('div')
  actions.className = 'draft-actions'
  actions.append(
    actionButton('取消', 'draft-cancel', DRAFT_ID),
    actionButton('保存', 'draft-save', DRAFT_ID, 'is-primary')
  )

  fields.append(projectSelect, agentSelect, actions)
  body.append(input, fields)
  item.append(gutter, marker, body)
  return item
}

function createItemElement(todo, index) {
  if (todo.__draft) return createDraftElement(todo, index)

  const item = document.createElement('li')
  item.className = 'item'
  if (todo.done) item.classList.add('is-done')
  if (todo.archived) item.classList.add('is-archive')
  if (state.editingId === todo.id) item.classList.add('is-editing')
  item.dataset.id = todo.id
  item.dataset.index = String(index)
  item.style.top = `${virtual.offsets[index] ?? 0}px`
  item.draggable = !todo.archived && state.editingId !== todo.id

  if (!todo.archived) {
    const handle = document.createElement('button')
    handle.className = 'handle'
    handle.type = 'button'
    handle.title = '拖拽排序'
    handle.tabIndex = -1
    handle.textContent = '⋮⋮'
    item.append(handle)

    const checkWrap = document.createElement('label')
    checkWrap.className = 'check-wrap'
    const check = document.createElement('input')
    check.className = 'check'
    check.type = 'checkbox'
    check.checked = todo.done === true
    check.dataset.id = todo.id
    check.setAttribute(
      'aria-label',
      todo.done ? `取消完成：${todo.title}` : `标为完成：${todo.title}`
    )
    const box = document.createElement('span')
    box.className = 'check-box'
    box.setAttribute('aria-hidden', 'true')
    const mark = document.createElement('span')
    mark.className = 'check-mark'
    box.append(mark)
    checkWrap.append(check, box)
    item.append(checkWrap)
  }

  const body = document.createElement('div')
  body.className = 'body'
  if (state.editingId === todo.id) {
    const input = document.createElement('input')
    input.className = 'edit-input'
    input.type = 'text'
    input.maxLength = 200
    input.value = state.editingTitle
    input.setAttribute('aria-label', `编辑待办：${todo.title}`)
    const editActions = document.createElement('div')
    editActions.className = 'edit-actions'
    editActions.append(
      actionButton('保存', 'save', todo.id, 'is-primary'),
      actionButton('取消', 'cancel', todo.id)
    )
    body.append(input, editActions)
  } else {
    const title = document.createElement('p')
    title.className = 'title'
    title.textContent = todo.title
    body.append(title)
  }

  const chips = []
  if (todo.projectName) chips.push(chip(todo.projectName, 'project'))
  if (todo.agentName || todo.agentKind) {
    chips.push(chip(todo.agentName || todo.agentKind, 'agent'))
  }
  if (todo.workspaceName && todo.workspaceName !== todo.projectName) {
    chips.push(chip(todo.workspaceName, 'workspace'))
  }
  if (chips.length > 0) {
    const meta = document.createElement('div')
    meta.className = 'meta'
    meta.append(...chips)
    body.append(meta)
  }

  item.append(body)

  if (state.editingId !== todo.id) {
    const actions = document.createElement('div')
    actions.className = 'actions'
    actions.append(
      actionButton('加入对话', 'insert', todo.id),
      actionButton('编辑', 'edit', todo.id),
      actionButton(todo.archived ? '恢复' : '归档', todo.archived ? 'restore' : 'archive', todo.id)
    )
    item.append(actions)
  }

  return item
}

function renderWindow(force) {
  const items = virtual.items
  const total = items.length
  if (total === 0) {
    if (force || lastRange.start !== -1) {
      els.list.replaceChildren()
      lastRange = { start: -1, end: -1 }
    }
    return
  }
  const viewportHeight = els.viewport.clientHeight || 420
  const scrollTop = els.viewport.scrollTop
  const first = findIndexAt(Math.max(0, scrollTop))
  const last = findIndexAt(Math.max(0, scrollTop + viewportHeight))
  const start = Math.max(0, first - OVERSCAN)
  const end = Math.min(total, last + 1 + OVERSCAN)
  if (!force && start === lastRange.start && end === lastRange.end) return
  lastRange = { start, end }

  const activeEl = document.activeElement
  const wasEditingFocus =
    activeEl instanceof HTMLInputElement &&
    activeEl.classList.contains('edit-input') &&
    els.list.contains(activeEl)
  const wasDraftFocus =
    activeEl instanceof HTMLInputElement &&
    activeEl.classList.contains('draft-input') &&
    els.list.contains(activeEl)
  const selectionStart = wasEditingFocus || wasDraftFocus ? activeEl.selectionStart : null
  const selectionEnd = wasEditingFocus || wasDraftFocus ? activeEl.selectionEnd : null
  const selectAll = shouldFocusEdit

  const fragment = document.createDocumentFragment()
  for (let index = start; index < end; index += 1) {
    fragment.append(createItemElement(items[index], index))
  }
  els.list.replaceChildren(fragment)
  if (shouldFocusDraft) {
    shouldFocusDraft = false
    const input = els.list.querySelector('.draft-input')
    if (input) {
      if (document.activeElement !== input) input.focus()
      const end = input.value.length
      input.setSelectionRange(end, end)
    }
  } else if (shouldFocusEdit || wasEditingFocus) {
    const input = els.list.querySelector('.edit-input')
    if (input) {
      shouldFocusEdit = false
      if (document.activeElement !== input) input.focus()
      if (selectAll) input.select()
      else if (selectionStart !== null && selectionEnd !== null) {
        input.setSelectionRange(selectionStart, selectionEnd)
      }
    }
  } else if (wasDraftFocus) {
    const input = els.list.querySelector('.draft-input')
    if (input) {
      if (document.activeElement !== input) input.focus()
      if (selectionStart !== null && selectionEnd !== null) {
        input.setSelectionRange(selectionStart, selectionEnd)
      }
    }
  }
  scheduleMeasure()
}

function scheduleMeasure() {
  if (measureScheduled) return
  measureScheduled = true
  requestAnimationFrame(() => {
    measureScheduled = false
    measureRendered()
  })
}

function measureRendered() {
  if (virtual.items.length === 0) return
  const width = els.viewport.clientWidth || 320
  if (Math.abs(width - virtual.width) > 0.5) {
    buildLayout(virtual.items)
    lastRange = { start: -1, end: -1 }
    renderWindow(true)
    return
  }
  let changed = false
  for (const row of els.list.children) {
    if (!(row instanceof HTMLElement)) continue
    const index = Number(row.dataset.index)
    const todo = virtual.items[index]
    if (!todo || todo.id !== row.dataset.id) continue
    const height = row.getBoundingClientRect().height
    if (height <= 0) continue
    const key = heightKey(todo)
    const previous = heightCache.get(key)
    if (!previous || previous.width !== width || Math.abs(previous.height - height) > 0.5) {
      heightCache.set(key, { width, height })
    }
    if (Math.abs(virtual.heights[index] - height) > 0.5) {
      virtual.heights[index] = height
      changed = true
    }
  }
  if (!changed) return

  const anchorIndex = findIndexAt(els.viewport.scrollTop)
  const oldAnchor = virtual.offsets[anchorIndex] ?? 0
  let total = 0
  for (let index = 0; index < virtual.items.length; index += 1) {
    virtual.offsets[index] = total
    total += virtual.heights[index] + ROW_GAP
  }
  if (virtual.items.length > 0) total = Math.max(0, total - ROW_GAP)
  virtual.total = total
  els.list.style.height = `${total}px`
  const newAnchor = virtual.offsets[anchorIndex] ?? 0
  els.viewport.scrollTop += newAnchor - oldAnchor
  lastRange = { start: -1, end: -1 }
  renderWindow(true)
}

function updateEmptyState(items, isArchive) {
  let message = ''
  let visible = false
  if (isArchive) {
    if (state.archiveLoading && !state.archiveLoaded) {
      message = '正在加载归档…'
      visible = true
    } else if (items.length === 0) {
      visible = true
      if (state.archiveError) message = '加载归档失败，请重试。'
      else if (hasArchiveFilter()) message = '没有匹配的归档。'
      else message = '归档是空的。归档项仍会跨项目、跨 Agent 保留。'
    }
  } else if (items.length === 0) {
    visible = true
    message =
      state.active.length === 0
        ? '还没有待办，点下方的 ＋ 记下第一条吧。'
        : '没有匹配的待办。'
  }
  els.empty.hidden = !visible
  if (visible) els.empty.textContent = message
}

function renderFooter() {
  renderActiveFooter()
  if (state.tab !== 'archive') {
    els.footer.hidden = true
    els.footer.classList.remove('is-error')
    return
  }
  if (state.archiveLoading && !state.archiveLoaded) {
    els.footer.hidden = true
    els.footer.classList.remove('is-error')
    return
  }
  els.footer.hidden = false
  els.footer.classList.toggle('is-error', Boolean(state.archiveError))
  const count = state.archiveItems.length
  if (state.archiveError) {
    els.archiveInfo.textContent = count > 0 ? '加载更多失败，请重试' : '加载失败，请重试'
    els.archiveMore.hidden = false
    els.archiveMore.textContent = '重试'
    els.archiveMore.disabled = false
    return
  }
  if (count === 0 && !state.archiveHasMore) {
    els.archiveInfo.textContent = ''
    els.archiveMore.hidden = true
    return
  }
  if (hasArchiveFilter()) {
    els.archiveInfo.textContent = `已加载 ${count} 条`
  } else if (state.archiveLoaded) {
    const total = Math.max(state.archiveTotal, count)
    els.archiveInfo.textContent = state.archiveHasMore
      ? `已加载 ${count} / 共 ${total}`
      : `共 ${total} 条`
  }
  els.archiveMore.hidden = !state.archiveHasMore
  els.archiveMore.disabled = state.archiveLoadingMore
  els.archiveMore.textContent = state.archiveLoadingMore ? '加载中…' : '加载更多'
}

function updateFilterIndicator() {
  const count = (state.filterProject !== ALL ? 1 : 0) + (state.filterAgent !== ALL ? 1 : 0)
  els.filterToggle.classList.toggle('is-active', count > 0)
  els.filterBadge.hidden = count === 0
  els.filterBadge.textContent = String(count)
  els.filterToggle.setAttribute('aria-expanded', String(!els.filterPanel.hidden))
}

function renderView() {
  captureEditingDraft()
  els.scope.textContent = currentSummary()
  els.scope.title = currentLabel()
  const isArchive = state.tab === 'archive'
  els.tabActive.classList.toggle('is-active', !isArchive)
  els.tabArchive.classList.toggle('is-active', isArchive)
  els.tabActive.setAttribute('aria-selected', String(!isArchive))
  els.tabArchive.setAttribute('aria-selected', String(isArchive))
  els.count.textContent = String(state.active.length)
  els.count.classList.toggle('is-zero', state.active.length === 0)
  els.countArchive.textContent = String(state.archiveTotal)
  els.countArchive.classList.toggle('is-zero', state.archiveTotal === 0)
  updateFilterIndicator()

  els.addBar.hidden = isArchive || Boolean(state.draft)

  const baseItems = isArchive ? state.archiveItems : filteredActive()
  const items =
    !isArchive && state.draft
      ? [...baseItems, { __draft: true, id: DRAFT_ID, title: state.draft.title }]
      : baseItems
  updateEmptyState(items, isArchive)
  buildLayout(items)
  lastRange = { start: -1, end: -1 }
  if (!isArchive && state.draft && shouldFocusDraft) scrollDraftIntoView()
  renderWindow(true)
  renderFooter()
}

function scrollDraftIntoView() {
  const index = virtual.items.findIndex((todo) => todo.__draft)
  if (index < 0) return
  const top = virtual.offsets[index] ?? 0
  const bottom = top + (virtual.heights[index] ?? 0)
  const viewport = els.viewport
  const margin = 12
  if (top - margin < viewport.scrollTop) {
    viewport.scrollTop = Math.max(0, top - margin)
  } else if (bottom + margin > viewport.scrollTop + viewport.clientHeight) {
    viewport.scrollTop = Math.max(0, bottom + margin - viewport.clientHeight)
  }
}

function applyOrder(list, orderedIds) {
  const byId = new Map(list.map((todo) => [todo.id, todo]))
  const visible = new Set(orderedIds)
  const nextVisible = orderedIds.map((id) => byId.get(id)).filter(Boolean)
  const result = []
  let index = 0
  for (const todo of list) {
    if (visible.has(todo.id)) result.push(nextVisible[index++])
    else result.push(todo)
  }
  return result.filter(Boolean)
}

function upsertTodo(list, todo, prependNew) {
  const index = list.findIndex((item) => item.id === todo.id)
  if (index >= 0) {
    const next = list.slice()
    next[index] = todo
    return next
  }
  return prependNew ? [todo, ...list] : [...list, todo]
}

function applyDelta(delta) {
  if (!delta || typeof delta !== 'object') return
  let changed = false
  let reloadArchive = false
  if (delta.archiveReset === true) {
    resetArchiveState()
    reloadArchive = state.tab === 'archive'
    changed = true
  }
  if (Array.isArray(delta.activeRemoveIds)) {
    for (const id of delta.activeRemoveIds) {
      const next = state.active.filter((todo) => todo.id !== id)
      if (next.length !== state.active.length) {
        state.active = next
        changed = true
      }
    }
  }
  if (Array.isArray(delta.activeUpsert)) {
    for (const todo of delta.activeUpsert) {
      state.active = upsertTodo(state.active, todo, true)
      changed = true
    }
  }
  if (Array.isArray(delta.activeOrder)) {
    state.active = applyOrder(state.active, delta.activeOrder)
    changed = true
  }
  if (Array.isArray(delta.archiveRemoveIds)) {
    for (const id of delta.archiveRemoveIds) {
      const next = state.archiveItems.filter((todo) => todo.id !== id)
      if (next.length !== state.archiveItems.length) {
        state.archiveItems = next
        changed = true
      }
    }
  }
  if (Array.isArray(delta.archiveUpsert) && state.archiveLoaded) {
    for (const todo of delta.archiveUpsert) {
      const exists = state.archiveItems.some((item) => item.id === todo.id)
      if (exists && (!todo.archived || !matchesArchiveFilter(todo))) {
        state.archiveItems = state.archiveItems.filter((item) => item.id !== todo.id)
      } else if (todo.archived && matchesArchiveFilter(todo)) {
        state.archiveItems = upsertTodo(state.archiveItems, todo, true)
      }
      changed = true
    }
  }
  if (typeof delta.archiveTotal === 'number') {
    state.archiveTotal = delta.archiveTotal
    changed = true
  }
  if (
    state.editingId &&
    ((state.tab === 'active' && !state.active.some((todo) => todo.id === state.editingId)) ||
      (state.tab === 'archive' &&
        state.archiveLoaded &&
        !state.archiveItems.some((todo) => todo.id === state.editingId)))
  ) {
    state.editingId = null
    state.editingTitle = ''
  }
  if (changed) renderView()
  if (reloadArchive) void loadArchiveFirstPage()
}

function resetArchiveState() {
  archiveSeq += 1
  state.archiveItems = []
  state.archiveCursor = null
  state.archiveHasMore = false
  state.archiveLoaded = false
  state.archiveLoading = false
  state.archiveLoadingMore = false
  state.archiveError = ''
}

function archiveParams(cursor) {
  const params = { cursor: cursor ?? null, limit: PAGE_SIZE }
  if (state.filterProject !== ALL) params.projectId = state.filterProject
  if (state.filterAgent !== ALL) params.agentKey = state.filterAgent
  return params
}

async function loadArchiveFirstPage() {
  const token = ++archiveSeq
  state.archiveLoading = true
  state.archiveLoadingMore = false
  state.archiveError = ''
  state.archiveItems = []
  state.archiveCursor = null
  state.archiveHasMore = false
  state.archiveLoaded = false
  renderView()
  try {
    const result = await orca.plugin.request('space.archive.page', archiveParams(null))
    if (token !== archiveSeq) return
    state.archiveItems = Array.isArray(result.items) ? result.items : []
    state.archiveCursor = result.nextCursor ?? null
    state.archiveHasMore = result.hasMore === true
    if (typeof result.archiveTotal === 'number') state.archiveTotal = result.archiveTotal
    state.archiveLoaded = true
  } catch (error) {
    if (token !== archiveSeq) return
    state.archiveError = error.message || '加载失败'
    state.archiveLoaded = true
  } finally {
    if (token === archiveSeq) {
      state.archiveLoading = false
      renderView()
    }
  }
}

async function loadMoreArchive() {
  if (state.archiveLoading || state.archiveLoadingMore || !state.archiveHasMore) return
  const token = archiveSeq
  state.archiveLoadingMore = true
  state.archiveError = ''
  renderFooter()
  const previousScroll = els.viewport.scrollTop
  try {
    const result = await orca.plugin.request('space.archive.page', archiveParams(state.archiveCursor))
    if (token !== archiveSeq) return
    const existing = new Set(state.archiveItems.map((todo) => todo.id))
    const additions = (Array.isArray(result.items) ? result.items : []).filter(
      (todo) => !existing.has(todo.id)
    )
    state.archiveItems = state.archiveItems.concat(additions)
    state.archiveCursor = result.nextCursor ?? null
    state.archiveHasMore = result.hasMore === true
    if (typeof result.archiveTotal === 'number') state.archiveTotal = result.archiveTotal
  } catch (error) {
    if (token !== archiveSeq) return
    state.archiveError = error.message || '加载失败'
  } finally {
    if (token === archiveSeq) {
      state.archiveLoadingMore = false
      renderView()
      els.viewport.scrollTop = previousScroll
      lastRange = { start: -1, end: -1 }
      renderWindow(true)
    }
  }
}

function maybeLoadMoreOnScroll() {
  if (
    state.tab !== 'archive' ||
    state.archiveLoading ||
    state.archiveLoadingMore ||
    !state.archiveHasMore ||
    state.archiveError
  ) {
    return
  }
  const viewport = els.viewport
  if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 140) {
    void loadMoreArchive()
  }
}

function switchTab(tab) {
  if (state.tab === tab) return
  scrollMemory[state.tab] = els.viewport.scrollTop
  state.tab = tab
  state.editingId = null
  state.editingTitle = ''
  shouldFocusEdit = false
  const revealDraft = tab === 'active' && Boolean(state.draft)
  if (revealDraft) shouldFocusDraft = true
  renderView()
  if (!revealDraft) {
    els.viewport.scrollTop = tab === 'archive' && !state.archiveLoaded ? 0 : scrollMemory[tab] ?? 0
  }
  lastRange = { start: -1, end: -1 }
  renderWindow(true)
  if (tab === 'archive' && !state.archiveLoaded && !state.archiveLoading) {
    void loadArchiveFirstPage()
  }
}

function onFilterChanged() {
  if (state.tab === 'archive') {
    resetArchiveState()
    renderView()
    void loadArchiveFirstPage()
  } else {
    renderView()
  }
}

function startEdit(todo) {
  state.editingId = todo.id
  state.editingTitle = todo.title
  shouldFocusEdit = true
  renderView()
  const input = els.list.querySelector('.edit-input')
  if (input) {
    shouldFocusEdit = false
    input.focus()
    input.select()
  }
}

function cancelEdit() {
  state.editingId = null
  state.editingTitle = ''
  shouldFocusEdit = false
  renderView()
}

async function saveEdit(id) {
  const title = state.editingTitle.trim()
  if (!title) {
    showStatus('待办内容不能为空', true)
    return
  }
  const ok = await mutate('space.update', { id, title })
  if (!ok) return
  state.editingId = null
  state.editingTitle = ''
  renderView()
}

async function insertToChat(todo) {
  showStatus('')
  try {
    const result = await orca.plugin.request('space.insertToChat', { id: todo.id })
    showStatus(
      result && result.copied
        ? '当前对话无法直接写入。已复制待办，请粘贴到输入框'
        : '已插入当前对话输入，未发送'
    )
  } catch (error) {
    showStatus(error.message || '操作失败', true)
  }
}

async function mutate(name, input) {
  showStatus('')
  try {
    const result = await orca.plugin.request(name, input)
    applyDelta(result)
    return true
  } catch (error) {
    showStatus(error.message || '操作失败', true)
    return false
  }
}

async function archiveCompleted() {
  if (state.archivingCompleted) return
  const count = completedCount()
  if (count === 0 || state.draft || state.editingId) return
  showStatus('')
  state.archivingCompleted = true
  renderActiveFooter()
  try {
    const result = await orca.plugin.request('space.archiveCompleted', {})
    state.archivingCompleted = false
    const archivedCount =
      typeof result?.archivedCount === 'number' ? result.archivedCount : count
    applyDelta(result)
    if (archivedCount > 0) {
      showStatus(`已归档 ${archivedCount} 条已完成待办，可在「归档」中恢复`, false, true)
    } else {
      showStatus('没有已完成的待办')
    }
  } catch (error) {
    state.archivingCompleted = false
    renderActiveFooter()
    showStatus(error.message || '归档失败，请重试', true)
  }
}

function draftInputValue(draft) {
  const input = { title: draft.title.trim() }
  const projectValue = draft.projectId || NONE
  if (projectValue === NONE) input.projectId = null
  else if (projectValue === CURRENT) input.projectId = state.catalog.current.projectId
  else input.projectId = projectValue
  const agentValue = draft.agentKey || NONE
  if (agentValue === NONE) input.agentKey = null
  else if (agentValue === CURRENT) input.agentKey = state.catalog.current.agentKey
  else input.agentKey = agentValue
  const lastActive = state.active[state.active.length - 1]
  input.afterId = lastActive ? lastActive.id : null
  return input
}

function focusDraftInput() {
  shouldFocusDraft = false
  const input = els.list.querySelector('.draft-input')
  if (!input) return
  input.focus()
  const end = input.value.length
  input.setSelectionRange(end, end)
}

function openDraft() {
  if (state.draftSaving) return
  showStatus('')
  if (state.editingId) {
    state.editingId = null
    state.editingTitle = ''
    shouldFocusEdit = false
  }
  if (state.tab !== 'active') {
    state.tab = 'active'
  }
  if (!state.draft) {
    state.draft = {
      title: '',
      projectId: state.filterProject !== ALL ? state.filterProject : NONE,
      agentKey: state.filterAgent !== ALL ? state.filterAgent : NONE
    }
  }
  shouldFocusDraft = true
  renderView()
  focusDraftInput()
}

function cancelDraft() {
  if (!state.draft) return
  state.draft = null
  shouldFocusDraft = false
  showStatus('')
  renderView()
  els.addBar.focus()
}

async function saveDraft() {
  if (!state.draft || state.draftSaving) return
  const title = state.draft.title.trim()
  if (!title) {
    showStatus('请先填写待办内容', true)
    focusDraftInput()
    return
  }
  const previous = state.draft
  const input = draftInputValue(previous)
  state.draft = null
  shouldFocusDraft = false
  state.draftSaving = true
  showStatus('')
  try {
    const ok = await mutate('space.add', input)
    if (!ok) {
      state.draft = previous
      shouldFocusDraft = true
      renderView()
      focusDraftInput()
    }
  } finally {
    state.draftSaving = false
  }
}

function applyInit(snapshot) {
  if (!snapshot) return
  state.active = Array.isArray(snapshot.todos) ? snapshot.todos.slice() : []
  state.archiveTotal = typeof snapshot.archiveTotal === 'number' ? snapshot.archiveTotal : 0
  if (snapshot.catalog) state.catalog = snapshot.catalog
  resetArchiveState()
  fillAllSelects()
  renderView()
}

function applyCatalog(catalog) {
  if (!catalog) return
  const previousProject = state.filterProject
  const previousAgent = state.filterAgent
  state.catalog = catalog
  fillFilterSelects()
  if (
    state.tab === 'archive' &&
    (previousProject !== state.filterProject || previousAgent !== state.filterAgent)
  ) {
    resetArchiveState()
    renderView()
    void loadArchiveFirstPage()
    return
  }
  renderView()
}

function bindListEvents() {
  els.list.addEventListener('click', (event) => {
    const button =
      event.target instanceof Element ? event.target.closest('button[data-action]') : null
    if (!button) return
    const action = button.dataset.action
    const id = button.dataset.id
    if (!id) return
    if (action === 'draft-save') {
      void saveDraft()
      return
    }
    if (action === 'draft-cancel') {
      cancelDraft()
      return
    }
    const todo = findLoadedTodo(id)
    if (action === 'edit') {
      if (todo) startEdit(todo)
    } else if (action === 'insert') {
      if (todo) void insertToChat(todo)
    } else if (action === 'archive') {
      void mutate('space.archive', { id })
    } else if (action === 'restore') {
      void mutate('space.restore', { id })
    } else if (action === 'save') {
      void saveEdit(id)
    } else if (action === 'cancel') {
      cancelEdit()
    }
  })

  els.list.addEventListener('change', (event) => {
    const target = event.target
    if (target instanceof HTMLInputElement && target.classList.contains('check')) {
      const id = target.dataset.id
      if (id) void mutate('space.setDone', { id, done: target.checked })
      return
    }
    if (target instanceof HTMLSelectElement && target.classList.contains('draft-select')) {
      if (!state.draft) return
      const field = target.dataset.draftField
      if (field === 'project') {
        state.draft.projectId = target.value
        target.classList.toggle('is-set', target.value !== NONE)
        const agentSelect = els.list.querySelector('.draft-select[data-draft-field="agent"]')
        if (agentSelect instanceof HTMLSelectElement) {
          state.draft.agentKey = fillDraftAgentSelect(
            agentSelect,
            state.draft.projectId,
            state.draft.agentKey
          )
        }
      } else if (field === 'agent') {
        state.draft.agentKey = target.value
        target.classList.toggle('is-set', target.value !== NONE)
      }
      scheduleMeasure()
    }
  })

  els.list.addEventListener('input', (event) => {
    const target = event.target
    if (target instanceof HTMLInputElement && target.classList.contains('draft-input')) {
      if (state.draft) state.draft.title = target.value
      return
    }
    if (target instanceof HTMLInputElement && target.classList.contains('edit-input')) {
      state.editingTitle = target.value
    }
  })

  els.list.addEventListener('keydown', (event) => {
    const target = event.target
    if (!(target instanceof HTMLInputElement)) return
    if (target.classList.contains('draft-input')) {
      if (event.isComposing) return
      if (event.key === 'Enter') {
        event.preventDefault()
        void saveDraft()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        cancelDraft()
      }
      return
    }
    if (!target.classList.contains('edit-input')) return
    const item = target.closest('.item')
    const id = item?.dataset.id
    if (!id) return
    if (event.key === 'Enter') {
      event.preventDefault()
      void saveEdit(id)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      cancelEdit()
    }
  })

  els.list.addEventListener('dragstart', (event) => {
    const item = event.target instanceof Element ? event.target.closest('.item') : null
    if (!item || item.classList.contains('is-draft') || state.tab !== 'active' || state.editingId) {
      event.preventDefault()
      return
    }
    const id = item.dataset.id
    if (!id) return
    state.dragId = id
    item.classList.add('is-dragging')
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', id)
    }
  })

  els.list.addEventListener('dragend', () => {
    state.dragId = null
    for (const node of els.list.querySelectorAll('.is-dragging, .is-drop-target')) {
      node.classList.remove('is-dragging', 'is-drop-target')
    }
  })

  els.list.addEventListener('dragover', (event) => {
    if (state.tab !== 'active') return
    const item = event.target instanceof Element ? event.target.closest('.item') : null
    if (!item || item.classList.contains('is-draft')) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    item.classList.add('is-drop-target')
  })

  els.list.addEventListener('dragleave', (event) => {
    const item = event.target instanceof Element ? event.target.closest('.item') : null
    item?.classList.remove('is-drop-target')
  })

  els.list.addEventListener('drop', (event) => {
    if (state.tab !== 'active') return
    const item = event.target instanceof Element ? event.target.closest('.item') : null
    if (!item || item.classList.contains('is-draft')) return
    event.preventDefault()
    item.classList.remove('is-drop-target')
    const fromId =
      state.dragId ||
      (event.dataTransfer ? event.dataTransfer.getData('text/plain') : '')
    const toId = item.dataset.id
    if (!fromId || !toId || fromId === toId) return
    const ids = filteredActive().map((todo) => todo.id)
    const from = ids.indexOf(fromId)
    const to = ids.indexOf(toId)
    if (from < 0 || to < 0) return
    ids.splice(to, 0, ids.splice(from, 1)[0])
    void mutate('space.reorder', { archived: false, ids })
  })
}

function bindStaticEvents() {
  els.tabActive.addEventListener('click', () => switchTab('active'))
  els.tabArchive.addEventListener('click', () => switchTab('archive'))
  els.filterProject.addEventListener('change', () => {
    state.filterProject = els.filterProject.value
    onFilterChanged()
  })
  els.filterAgent.addEventListener('change', () => {
    state.filterAgent = els.filterAgent.value
    onFilterChanged()
  })
  els.filterToggle.addEventListener('click', () => {
    els.filterPanel.hidden = !els.filterPanel.hidden
    updateFilterIndicator()
  })
  els.addBar.addEventListener('click', () => openDraft())
  els.archiveCompleted.addEventListener('click', () => {
    void archiveCompleted()
  })
  document.addEventListener('pointerdown', (event) => {
    if (els.filterPanel.hidden) return
    const target = event.target
    if (target instanceof Node && (els.filterPanel.contains(target) || els.filterToggle.contains(target))) {
      return
    }
    els.filterPanel.hidden = true
    updateFilterIndicator()
  })
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.isComposing) return
    if (event.key === 'Escape' && !els.filterPanel.hidden) {
      els.filterPanel.hidden = true
      updateFilterIndicator()
      return
    }
    if (event.key !== 'n' && event.key !== 'N') return
    const target = event.target
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === 'INPUT' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'TEXTAREA')
    ) {
      return
    }
    if (state.editingId) return
    event.preventDefault()
    openDraft()
  })
  els.viewport.addEventListener('scroll', () => {
    if (scrollRaf) return
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0
      renderWindow(false)
      maybeLoadMoreOnScroll()
    })
  })
  els.archiveMore.addEventListener('click', () => {
    if (state.archiveLoading || state.archiveLoadingMore) return
    if (state.archiveError && state.archiveItems.length === 0) {
      resetArchiveState()
      void loadArchiveFirstPage()
      return
    }
    if (state.archiveHasMore) void loadMoreArchive()
  })
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      const width = els.viewport.clientWidth || 320
      if (Math.abs(width - virtual.width) > 0.5 && virtual.items.length > 0) {
        buildLayout(virtual.items)
        lastRange = { start: -1, end: -1 }
        renderWindow(true)
      }
    })
    observer.observe(els.viewport)
  }
}

async function boot() {
  bindStaticEvents()
  bindListEvents()
  orca.plugin.on('space.delta', applyDelta)
  orca.plugin.on('catalog.changed', applyCatalog)
  orca.on('theme', () => {})

  try {
    applyInit(await orca.plugin.request('space.get'))
    showStatus('')
  } catch (error) {
    showStatus(error.message || '无法加载 todospace', true)
  }
}

void boot()
