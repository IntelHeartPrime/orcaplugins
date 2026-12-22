import type {
  AddTodoInput,
  ArchivePage,
  ArchivePageInput,
  SetTodoDoneInput,
  SpaceCatalog,
  SpaceDelta,
  SpaceSnapshot,
  Todo,
  UpdateTodoInput
} from './types'

export type {
  AddTodoInput,
  ArchivePage,
  ArchivePageInput,
  SetTodoDoneInput,
  SpaceCatalog,
  SpaceDelta,
  SpaceSnapshot,
  Todo,
  UpdateTodoInput
}

declare module 'orca' {
  interface PluginRequests {
    'space.get': { output: SpaceSnapshot }
    'space.add': { input: AddTodoInput; output: SpaceDelta }
    'space.update': { input: UpdateTodoInput; output: SpaceDelta }
    'space.setDone': { input: SetTodoDoneInput; output: SpaceDelta }
    'space.archive': { input: { id: string }; output: SpaceDelta }
    'space.archiveCompleted': { input: Record<string, never>; output: SpaceDelta }
    'space.restore': { input: { id: string }; output: SpaceDelta }
    'space.reorder': { input: { archived?: boolean; ids: string[] }; output: SpaceDelta }
    'space.archive.page': { input: ArchivePageInput; output: ArchivePage }
    'space.insertToChat': { input: { id: string }; output: { copied?: boolean } }
  }
  interface PluginPanelEvents {
    'space.delta': SpaceDelta
    'catalog.changed': SpaceCatalog
  }
}
