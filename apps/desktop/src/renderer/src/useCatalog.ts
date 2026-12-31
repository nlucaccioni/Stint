// SPDX-License-Identifier: GPL-3.0-or-later
import { useCallback, useEffect, useState } from 'react'
import type {
  Budget,
  BudgetRestart,
  Client,
  ClientEdits,
  ClientInput,
  Project,
  ProjectEdits,
  ProjectInput,
} from '@stint/core'
import { api, onEvent } from './api'
import { errorMessage } from '@stint/ui'

interface CatalogState {
  clients: Client[]
  projects: Project[]
  /** Every budget record, current and past. */
  budgets: Budget[]
  loaded: boolean
  loadError: string | null
}

const initial: CatalogState = {
  clients: [],
  projects: [],
  budgets: [],
  loaded: false,
  loadError: null,
}

async function fetchCatalog(): Promise<CatalogState> {
  try {
    const [clients, projects, budgets] = await Promise.all([
      api.listClients(),
      api.listProjects(),
      api.listBudgets(),
    ])
    return {
      clients,
      projects,
      budgets,
      loaded: true,
      loadError: null,
    }
  } catch (e) {
    return { ...initial, loaded: true, loadError: errorMessage(e) }
  }
}

/** Clients, projects and budgets from the main process, reloaded after every change. */
export function useCatalog() {
  const [state, setState] = useState<CatalogState>(initial)

  useEffect(() => {
    let active = true
    const load = () => void fetchCatalog().then((next) => active && setState(next))
    load()
    // Another window may have made the change: the quick switcher stays open, hidden,
    // while projects are edited in the main window.
    const unsubscribe = onEvent('catalogChanged', load)
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  /** Run a change and wait for the refreshed lists, so a form closes onto them. Errors are re-thrown so the caller can show them. */
  const mutate = useCallback(async <T>(change: Promise<T>): Promise<T> => {
    const result = await change
    setState(await fetchCatalog())
    return result
  }, [])

  return {
    ...state,
    createClient: (input: ClientInput) => mutate(api.createClient(input)),
    updateClient: (id: string, edits: ClientEdits) => mutate(api.updateClient(id, edits)),
    moveClient: (id: string, beforeId: string | null) => mutate(api.moveClient(id, beforeId)),
    createProject: (input: ProjectInput) => mutate(api.createProject(input)),
    updateProject: (id: string, edits: ProjectEdits, moveTime?: boolean) =>
      mutate(api.updateProject(id, edits, moveTime)),
    moveProject: (id: string, beforeId: string | null) => mutate(api.moveProject(id, beforeId)),
    restartBudget: (projectId: string, changes: BudgetRestart) =>
      mutate(api.restartBudget(projectId, changes)),
    countEarlierTime: (projectId: string) => mutate(api.countEarlierTime(projectId)),
    deleteClient: (id: string) => mutate(api.deleteClient(id)),
    deleteProject: (id: string) => mutate(api.deleteProject(id)),
  }
}
