// SPDX-License-Identifier: GPL-3.0-or-later
// Clients, projects, and budgets.
import { z } from 'zod'
import {
  assertBudgetHasRate,
  budgetAt,
  budgetChange,
  countEarlierTime,
  restartBudget,
  billedOverageEnd,
  projectBudgets,
  keyAtEnd,
  keyForMove,
  clientPatch,
  currencyChange,
  deleteProjectSessions,
  projectSessionsToConvert,
  setSessionsBillable,
  newClient,
  newProject,
  projectPatch,
  stamp,
  StintError,
  withoutFavorites,
  type BudgetChange,
  type BudgetTerms,
} from '@stint/core'
import { transaction } from '../db/connection'
import { deleteProjectBudgets, insertBudget, listBudgets, updateBudget } from '../db/budgets'
import { insertClient, listClients, updateClient } from '../db/clients'
import { getPreferences, setPreferences } from '../db/preferences'
import { insertProject, listProjects, updateProject } from '../db/projects'
import { listProjectSessions } from '../db/sessions'
import type { ApiContext, ApiHandlers } from './context'
import { id } from './schemas'

const name = z.string().max(1000)
const color = z.string().max(20)
const rate = z.number().nullable()
const budget = z
  .strictObject({
    capMinutes: z.number().nullable(),
    capCents: z.number().nullable(),
    period: z.enum(['total', 'week', 'month']),
    resetDay: z.number(),
    feeCents: z.number().nullable(),
    overage: z.enum(['none', 'hourly']),
  })
  .nullable()
const budgetRestart = z.strictObject({
  capMinutes: z.number().nullable(),
  capCents: z.number().nullable(),
  feeCents: z.number().nullable(),
})
const billingType = z.enum(['hourly', 'fixed'])
const clientInput = z.strictObject({ name, color, hourlyRateCents: rate, currency: z.string() })
const clientEdits = z.strictObject({
  name: name.optional(),
  color: color.optional(),
  hourlyRateCents: rate.optional(),
  currency: z.string().optional(),
  archived: z.boolean().optional(),
})
const projectInput = z.strictObject({
  clientId: id,
  name,
  hourlyRateCents: rate,
  billableByDefault: z.boolean(),
  billingType: billingType.optional(),
  budget: budget.optional(),
})
const projectEdits = z.strictObject({
  name: name.optional(),
  hourlyRateCents: rate.optional(),
  billableByDefault: z.boolean().optional(),
  archived: z.boolean().optional(),
  billingType: billingType.optional(),
  budget: budget.optional(),
  countEarlierTime: z.boolean().optional(),
})

export function catalogHandlers(context: ApiContext) {
  const { db, deps, ctx, localZone, existingClient, existingProject, changeSessions } = context
  /**
   * Deleted projects can't stay in favorite slots. Only saves: runs inside the
   * delete's transaction, so the caller announces the change once it's committed
   * (with `preferencesChanged`), never for a delete that's rolled back.
   * Returns whether anything changed.
   */
  function dropFavorites(projectIds: string[]): boolean {
    const { favorites } = getPreferences(db)
    const next = withoutFavorites(favorites, projectIds)
    if (next.every((id, i) => id === favorites[i])) return false
    setPreferences(db, { favorites: next }, ctx())
    return true
  }

  function preferencesChanged(): void {
    deps.onPreferencesChanged?.(getPreferences(db))
  }

  function saveBudgetChange(change: BudgetChange): void {
    if (change.kind === 'insert') insertBudget(db, change.budget)
    else updateBudget(db, change.id, change.patch)
  }

  return {
    listClients: () => listClients(db),

    createClient: (...args) => {
      const [input] = z.tuple([clientInput]).parse(args)
      // New clients go at the end of the user's order.
      const client = newClient(input, ctx(), keyAtEnd(listClients(db)))
      insertClient(db, client)
      deps.onCatalogChanged?.()
      return client
    },

    moveClient: (...args) => {
      const [clientId, beforeId] = z.tuple([id, id.nullable()]).parse(args)
      existingClient(clientId)
      if (beforeId !== null) existingClient(beforeId)
      const sortKey = keyForMove(listClients(db), clientId, beforeId)
      updateClient(db, clientId, { sortKey, ...stamp(ctx()) })
      deps.onCatalogChanged?.()
      return existingClient(clientId)
    },

    updateClient: (...args) => {
      const [clientId, edits] = z.tuple([id, clientEdits]).parse(args)
      const client = existingClient(clientId)
      transaction(db, () => {
        if (edits.currency !== undefined) {
          // Refused while the client has billed time; otherwise its projects'
          // rates and money budgets are carried over to the new currency.
          const projects = listProjects(db).filter((p) => p.clientId === clientId)
          const sessions = listProjectSessions(
            db,
            projects.map((p) => p.id),
          )
          const changes = currencyChange(
            client,
            edits.currency,
            projects,
            listBudgets(db),
            sessions,
            ctx(),
          )
          for (const { id: projectId, patch } of changes.projects) {
            updateProject(db, projectId, patch)
          }
          for (const { id: budgetId, patch } of changes.budgets) updateBudget(db, budgetId, patch)
        }
        updateClient(db, clientId, clientPatch(edits, ctx()))
      })
      deps.onCatalogChanged?.()
      return existingClient(clientId)
    },

    listProjects: () => listProjects(db),

    createProject: (...args) => {
      const [input] = z.tuple([projectInput]).parse(args)
      const client = existingClient(input.clientId)
      const siblings = listProjects(db).filter((p) => p.clientId === client.id)
      const { project, budget } = newProject(input, ctx(), keyAtEnd(siblings))
      if (budget) assertBudgetHasRate(budget, project, client)
      transaction(db, () => {
        insertProject(db, project)
        if (budget) insertBudget(db, budget)
      })
      deps.onCatalogChanged?.()
      return project
    },

    /** Reorders a project among its own client's projects. */
    moveProject: (...args) => {
      const [projectId, beforeId] = z.tuple([id, id.nullable()]).parse(args)
      const project = existingProject(projectId)
      const siblings = listProjects(db).filter((p) => p.clientId === project.clientId)
      if (beforeId !== null && !siblings.some((p) => p.id === beforeId)) {
        throw new StintError('not-found', "That project isn't under the same client.")
      }
      const sortKey = keyForMove(siblings, projectId, beforeId)
      updateProject(db, projectId, { sortKey, ...stamp(ctx()) })
      deps.onCatalogChanged?.()
      return existingProject(projectId)
    },

    updateProject: (...args) => {
      const [projectId, edits, moveTime] = z
        .tuple([id, projectEdits, z.boolean().optional()])
        .parse(args)
      const project = existingProject(projectId)
      const patch = projectPatch(edits, ctx())
      const next = { ...project, ...patch }
      const current = budgetAt(listBudgets(db), projectId, ctx().now)
      const change = budgetChange(
        {
          projectId,
          billingType: next.billingType,
          billingTypeChanged: next.billingType !== project.billingType,
          countEarlierTime: edits.countEarlierTime,
          current,
          terms: edits.budget,
          zone: localZone(),
          billedUntil: billedOverageEnd(
            projectBudgets(listBudgets(db), projectId),
            listProjectSessions(db, [projectId]),
            localZone(),
          ),
        },
        ctx(),
      )
      // Only checked when the budget changes: a rate removed later just shows "No rate".
      if (change) {
        const terms: BudgetTerms =
          change.kind === 'insert' ? change.budget : { ...current!, ...change.patch }
        assertBudgetHasRate(terms, next, existingClient(project.clientId))
      }
      const save = () => {
        updateProject(db, projectId, patch)
        if (change) saveBudgetChange(change)
      }
      const billable = edits.billableByDefault
      if (moveTime && billable !== undefined && billable !== project.billableByDefault) {
        // The user chose to bring the project's unbilled time along (SPEC.md §4).
        changeSessions(() => {
          save()
          const toConvert = projectSessionsToConvert(
            listProjectSessions(db, [projectId]),
            projectId,
            billable,
          )
          return setSessionsBillable(toConvert, billable, ctx())
        })
      } else {
        transaction(db, save)
      }
      deps.onCatalogChanged?.()
      return existingProject(projectId)
    },

    listBudgets: () => listBudgets(db),

    restartBudget: (...args) => {
      const [projectId, changes] = z.tuple([id, budgetRestart]).parse(args)
      const project = existingProject(projectId)
      const c = ctx()
      const record = restartBudget(
        {
          projectId,
          billingType: project.billingType,
          current: budgetAt(listBudgets(db), projectId, c.now),
          changes,
        },
        c,
      )
      assertBudgetHasRate(record, project, existingClient(project.clientId))
      insertBudget(db, record)
      deps.onCatalogChanged?.()
      return record
    },

    countEarlierTime: (...args) => {
      const [projectId] = z.tuple([id]).parse(args)
      const project = existingProject(projectId)
      const changes = countEarlierTime(
        projectBudgets(listBudgets(db), projectId),
        project.billingType,
        ctx(),
      )
      transaction(db, () => changes.forEach(saveBudgetChange))
      deps.onCatalogChanged?.()
    },

    // Deleting takes the project's sessions with it (soft delete), so no time is
    // left pointing at a missing project. Billed time blocks it: archive instead.
    deleteProject: (...args) => {
      const [projectId] = z.tuple([id]).parse(args)
      existingProject(projectId)
      let favoritesChanged = false
      changeSessions(() => {
        const changes = deleteProjectSessions(
          listProjectSessions(db, [projectId]),
          new Set([projectId]),
          'project',
          ctx(),
        )
        updateProject(db, projectId, { deletedAt: ctx().now, ...stamp(ctx()) })
        deleteProjectBudgets(db, [projectId], stamp(ctx()))
        favoritesChanged = dropFavorites([projectId])
        return changes
      })
      if (favoritesChanged) preferencesChanged()
      deps.onCatalogChanged?.()
    },

    /** Also deletes the client's projects and their sessions. */
    deleteClient: (...args) => {
      const [clientId] = z.tuple([id]).parse(args)
      existingClient(clientId)
      let favoritesChanged = false
      changeSessions(() => {
        const projectIds = listProjects(db)
          .filter((p) => p.clientId === clientId)
          .map((p) => p.id)
        const changes = deleteProjectSessions(
          listProjectSessions(db, projectIds),
          new Set(projectIds),
          'client',
          ctx(),
        )
        const now = ctx().now
        for (const p of projectIds) updateProject(db, p, { deletedAt: now, ...stamp(ctx()) })
        deleteProjectBudgets(db, projectIds, stamp(ctx()))
        updateClient(db, clientId, { deletedAt: now, ...stamp(ctx()) })
        favoritesChanged = dropFavorites(projectIds)
        return changes
      })
      if (favoritesChanged) preferencesChanged()
      deps.onCatalogChanged?.()
    },
  } satisfies Partial<ApiHandlers>
}
