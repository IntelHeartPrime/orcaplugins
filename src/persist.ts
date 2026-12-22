import type { OrcaWorkerApi } from 'orca/worker'
import {
  ARCHIVE_CHUNK_SIZE,
  ARCHIVE_KEY_PREFIX,
  RECENT_ARCHIVED_KEEP,
  STORE_KEY,
  archiveChunkKey,
  isLegacySpace,
  legacyGroups,
  makeChunkMeta,
  normalizeChunk,
  normalizeSpace
} from './store'
import type { ArchiveChunkMeta, Todo, TodoSpace } from './types'

export const HOT_WRITE_DEBOUNCE_MS = 200
export const HOT_WRITE_MAX_WAIT_MS = 1000
const CHUNK_CACHE_MAX = 4

export class Persist {
  private chain: Promise<unknown> = Promise.resolve()
  private hotTimer: ReturnType<typeof setTimeout> | null = null
  private maxTimer: ReturnType<typeof setTimeout> | null = null
  private pendingHot: TodoSpace | null = null
  private chunks = new Map<string, Todo[]>()

  constructor(private readonly orca: OrcaWorkerApi) {}

  private enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const run = this.chain.then(
      () => task(),
      () => task()
    )
    this.chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  getRaw(key: string): Promise<unknown> {
    return this.enqueue(() => this.orca.storage.get(key))
  }

  listKeys(): Promise<string[]> {
    return this.enqueue(() => this.orca.storage.keys())
  }

  private clearHotTimers(): void {
    if (this.hotTimer) clearTimeout(this.hotTimer)
    if (this.maxTimer) clearTimeout(this.maxTimer)
    this.hotTimer = null
    this.maxTimer = null
  }

  scheduleHot(space: TodoSpace): void {
    this.pendingHot = space
    if (!this.hotTimer) {
      this.hotTimer = setTimeout(() => {
        this.hotTimer = null
        void this.flushScheduled()
      }, HOT_WRITE_DEBOUNCE_MS)
    }
    if (!this.maxTimer) {
      this.maxTimer = setTimeout(() => {
        this.maxTimer = null
        void this.flushScheduled()
      }, HOT_WRITE_MAX_WAIT_MS)
    }
  }

  private async flushScheduled(): Promise<void> {
    this.clearHotTimers()
    const space = this.pendingHot
    this.pendingHot = null
    if (!space) return
    try {
      await this.enqueue(() => this.orca.storage.set(STORE_KEY, space))
    } catch (error) {
      this.orca.log(`hot write failed: ${error instanceof Error ? error.message : String(error)}`)
      if (!this.pendingHot) this.pendingHot = space
      if (!this.hotTimer) {
        this.hotTimer = setTimeout(() => {
          this.hotTimer = null
          void this.flushScheduled()
        }, HOT_WRITE_MAX_WAIT_MS)
      }
    }
  }

  async writeHot(space: TodoSpace): Promise<void> {
    this.clearHotTimers()
    this.pendingHot = null
    await this.enqueue(() => this.orca.storage.set(STORE_KEY, space))
  }

  async flush(): Promise<void> {
    this.clearHotTimers()
    const space = this.pendingHot
    this.pendingHot = null
    if (space) {
      await this.enqueue(() => this.orca.storage.set(STORE_KEY, space))
    }
    await this.chain
  }

  private touchChunk(key: string): Todo[] | undefined {
    const cached = this.chunks.get(key)
    if (!cached) return undefined
    this.chunks.delete(key)
    this.chunks.set(key, cached)
    return cached
  }

  private cacheChunk(key: string, todos: Todo[]): void {
    this.chunks.delete(key)
    this.chunks.set(key, todos)
    while (this.chunks.size > CHUNK_CACHE_MAX) {
      const oldest = this.chunks.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.chunks.delete(oldest)
    }
  }

  async readChunk(key: string): Promise<Todo[]> {
    const cached = this.touchChunk(key)
    if (cached) return cached
    const raw = await this.enqueue(() => this.orca.storage.get(key))
    const todos = normalizeChunk(raw)
    this.cacheChunk(key, todos)
    return todos
  }

  async writeChunk(key: string, todos: Todo[]): Promise<void> {
    this.cacheChunk(key, todos)
    await this.enqueue(() => this.orca.storage.set(key, { version: 1, todos }))
  }

  async deleteChunk(key: string): Promise<void> {
    this.chunks.delete(key)
    await this.enqueue(() => this.orca.storage.delete(key))
  }
}

export async function loadInitialSpace(
  orca: OrcaWorkerApi,
  persist: Persist
): Promise<TodoSpace> {
  const raw = await persist.getRaw(STORE_KEY)
  if (!isLegacySpace(raw)) return normalizeSpace(raw)

  const groups = legacyGroups(raw) ?? { active: [], archived: [] }
  try {
    const keys = await persist.listKeys()
    for (const key of keys) {
      if (key.startsWith(ARCHIVE_KEY_PREFIX)) await persist.deleteChunk(key)
    }
  } catch (error) {
    orca.log(`clean stray chunks failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  const recentArchived = groups.archived.slice(0, RECENT_ARCHIVED_KEEP)
  const rest = groups.archived.slice(RECENT_ARCHIVED_KEEP)
  const now = Date.now()
  const archiveIndex: ArchiveChunkMeta[] = []
  let seq = 0
  for (let index = 0; index < rest.length; index += ARCHIVE_CHUNK_SIZE) {
    const batch = rest.slice(index, index + ARCHIVE_CHUNK_SIZE)
    const key = archiveChunkKey(now, seq++)
    await persist.writeChunk(key, batch)
    archiveIndex.push(makeChunkMeta(key, batch, now))
  }

  const space: TodoSpace = {
    version: 2,
    active: groups.active,
    recentArchived,
    archiveIndex
  }
  await persist.writeHot(space)
  return space
}
