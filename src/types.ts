export type Todo = {
  id: string
  title: string
  done: boolean
  doneAt: number | null
  archived: boolean
  createdAt: number
  archivedAt: number | null
  projectId: string | null
  projectName: string | null
  workspaceId: string | null
  workspaceName: string | null
  agentKey: string | null
  agentName: string | null
  agentKind: string | null
}

export type ArchiveChunkMeta = {
  key: string
  month: string
  count: number
  newestAt: number | null
  oldestAt: number | null
  projectIds: string[]
  agentKeys: string[]
}

export type TodoSpace = {
  version: 2
  active: Todo[]
  recentArchived: Todo[]
  archiveIndex: ArchiveChunkMeta[]
}

export type ArchiveChunk = {
  version: 1
  todos: Todo[]
}

export type ProjectOption = {
  id: string
  name: string
}

export type WorkspaceOption = {
  id: string
  name: string
  projectId: string | null
  projectName: string | null
}

export type AgentOption = {
  key: string
  title: string
  agent: string | null
  state: string
  terminalId: string | null
  workspaceId: string
  workspaceName: string
  projectId: string | null
  projectName: string | null
}

export type CurrentContext = {
  workspaceId: string | null
  workspaceName: string | null
  projectId: string | null
  projectName: string | null
  agentKey: string | null
  agentName: string | null
  agentKind: string | null
}

export type SpaceCatalog = {
  projects: ProjectOption[]
  workspaces: WorkspaceOption[]
  agents: AgentOption[]
  current: CurrentContext
}

export type SpaceSnapshot = {
  todos: Todo[]
  archiveTotal: number
  catalog: SpaceCatalog
}

export type SpaceDelta = {
  activeUpsert?: Todo[]
  activeRemoveIds?: string[]
  activeOrder?: string[]
  archiveUpsert?: Todo[]
  archiveRemoveIds?: string[]
  archiveTotal: number
  archiveReset?: boolean
  archivedCount?: number
}

export type ArchivePageInput = {
  cursor?: string | null
  limit?: number
  projectId?: string | null
  agentKey?: string | null
}

export type ArchivePage = {
  items: Todo[]
  nextCursor: string | null
  hasMore: boolean
  archiveTotal: number
}

export type AddTodoInput = {
  title: string
  projectId?: string | null
  agentKey?: string | null
  afterId?: string | null
}

export type UpdateTodoInput = {
  id: string
  title: string
}

export type SetTodoDoneInput = {
  id: string
  done: boolean
}
