import type { OrcaWorkerApi } from 'orca/worker'
import { emptyCatalog, pickCurrentAgent } from './store'
import type { AgentOption, CurrentContext, ProjectOption, SpaceCatalog, WorkspaceOption } from './types'

function agentKey(agent: {
  sessionId?: string | null
  terminalId: string | null
  title: string | null
  agent: string | null
  workspaceId: string
}): string {
  if (agent.sessionId) return `session:${agent.sessionId}`
  if (agent.terminalId) return `terminal:${agent.terminalId}`
  return `workspace:${agent.workspaceId}:${agent.agent ?? 'agent'}:${agent.title ?? ''}`
}

export async function loadCatalog(orca: OrcaWorkerApi): Promise<SpaceCatalog> {
  const catalog = emptyCatalog()
  try {
    const listed = await orca.host.call('project.list')
    catalog.projects = listed.projects
      .filter((project) => !project.hidden)
      .map(
        (project): ProjectOption => ({
          id: project.id,
          name: project.name
        })
      )
  } catch (error) {
    orca.log(`project.list failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  let workspaces: WorkspaceOption[] = []
  try {
    const listed = await orca.host.call('workspace.list', { includeStatus: true })
    workspaces = listed.workspaces.map((workspace) => ({
      id: workspace.id,
      name: workspace.name,
      projectId: workspace.projectId ?? null,
      projectName: workspace.project ?? null
    }))
    catalog.workspaces = workspaces
    if (catalog.projects.length === 0) {
      const seen = new Map<string, ProjectOption>()
      for (const workspace of workspaces) {
        if (!workspace.projectId || seen.has(workspace.projectId)) continue
        seen.set(workspace.projectId, {
          id: workspace.projectId,
          name: workspace.projectName ?? workspace.name
        })
      }
      catalog.projects = [...seen.values()]
    }
  } catch (error) {
    orca.log(`workspace.list failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  const agents: AgentOption[] = []
  for (const workspace of workspaces) {
    try {
      const listed = await orca.host.call('agents.list', { workspaceId: workspace.id })
      for (const agent of listed.agents) {
        agents.push({
          key: agentKey({ ...agent, workspaceId: workspace.id }),
          title: agent.title || agent.agent || 'Agent',
          agent: agent.agent,
          state: agent.state,
          terminalId: agent.terminalId,
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          projectId: workspace.projectId,
          projectName: workspace.projectName
        })
      }
    } catch (error) {
      orca.log(
        `agents.list ${workspace.id} failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  catalog.agents = agents

  let current: CurrentContext = emptyCatalog().current
  try {
    const context = await orca.host.call('workspace.readContext')
    if (context) {
      const workspace =
        workspaces.find((item) => item.id === context.workspaceId) ??
        workspaces.find((item) => item.name === context.displayName) ??
        null
      const currentAgents = workspace
        ? agents.filter((agent) => agent.workspaceId === workspace.id)
        : []
      if (currentAgents.length === 0 && context.workspaceId) {
        try {
          const listed = await orca.host.call('agents.list', { workspaceId: context.workspaceId })
          for (const agent of listed.agents) {
            currentAgents.push({
              key: agentKey({ ...agent, workspaceId: context.workspaceId }),
              title: agent.title || agent.agent || 'Agent',
              agent: agent.agent,
              state: agent.state,
              terminalId: agent.terminalId,
              workspaceId: context.workspaceId,
              workspaceName: context.displayName,
              projectId: workspace?.projectId ?? null,
              projectName: workspace?.projectName ?? null
            })
          }
        } catch {
          // Focused workspace agents are optional when the global list already failed.
        }
      }
      const picked = pickCurrentAgent(currentAgents, workspace?.id ?? context.workspaceId ?? null)
      current = {
        workspaceId: workspace?.id ?? context.workspaceId ?? null,
        workspaceName: workspace?.name ?? context.displayName,
        projectId: workspace?.projectId ?? null,
        projectName: workspace?.projectName ?? null,
        agentKey: picked?.key ?? null,
        agentName: picked?.title ?? null,
        agentKind: picked?.agent ?? null
      }
    }
  } catch (error) {
    orca.log(`workspace.readContext failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  catalog.current = current
  return catalog
}
