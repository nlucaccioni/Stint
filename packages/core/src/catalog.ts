// SPDX-License-Identifier: GPL-3.0-or-later
// Creating and editing clients and projects. Each function validates, then returns
// a complete record (new) or the fields to change (edit), stamped with sync fields.
import {
  budgetTerms,
  earlierTimeMerge,
  hasBudget,
  planBudgetEdit,
  validBudgetTerms,
} from './budget'
import { newId as defaultNewId } from './ids'
import { keyBetween } from './order'
import type { ChangeContext } from './changes'
import { StintError } from './errors'
import { isLocked } from './lock'
import { currencyDigits, isSupportedCurrency } from './money'
import type { BillingType, Budget, BudgetTerms, Client, Project, Session } from './types'

export interface ClientInput {
  name: string
  color: string
  hourlyRateCents: number | null
  currency: string
}

export type ClientEdits = Partial<ClientInput & { archived: boolean }>

export interface ProjectInput {
  clientId: string
  name: string
  /** null = use the client's rate. */
  hourlyRateCents: number | null
  billableByDefault: boolean
  /** Omitted = hourly. */
  billingType?: BillingType
  /** null or omitted = no budget. Required (with a fee) for a fixed-fee project. */
  budget?: BudgetTerms | null
}

export type ProjectEdits = Partial<
  Omit<ProjectInput, 'clientId'> & {
    archived: boolean
    /**
     * With a switch between hourly and fixed-fee to a one-off budget: count the
     * time already tracked toward it (see canCountEarlierTime). Not saved itself.
     */
    countEarlierTime: boolean
  }
>

/**
 * True when time can be tracked on the project: neither it nor its client is
 * archived. (A timer already running on it can still be stopped.)
 */
export function canTakeTime(
  project: Pick<Project, 'archived'>,
  client: Pick<Client, 'archived'>,
): boolean {
  return !project.archived && !client.archived
}

const MAX_NAME = 100
const MAX_RATE_CENTS = 100_000_000 // $1,000,000/h: anything above is a typo

/** `sortKey` places it in the list; the API passes one after the last client. */
export function newClient(
  input: ClientInput,
  ctx: ChangeContext,
  sortKey = keyBetween(null, null),
): Client {
  return {
    ...syncFields(ctx),
    name: validName(input.name),
    sortKey,
    color: validColor(input.color),
    hourlyRateCents: validRate(input.hourlyRateCents),
    currency: validCurrency(input.currency),
    archived: false,
  }
}

export function clientPatch(edits: ClientEdits, ctx: ChangeContext): Partial<Client> {
  const patch: Partial<Client> = stamp(ctx)
  if (edits.name !== undefined) patch.name = validName(edits.name)
  if (edits.color !== undefined) patch.color = validColor(edits.color)
  if (edits.hourlyRateCents !== undefined) patch.hourlyRateCents = validRate(edits.hourlyRateCents)
  if (edits.currency !== undefined) patch.currency = validCurrency(edits.currency)
  if (edits.archived !== undefined) patch.archived = edits.archived
  return patch
}

/**
 * A new project, and its budget record if it has one. `sortKey` places it among
 * the client's projects; the API passes one after the last.
 */
export function newProject(
  input: ProjectInput,
  ctx: ChangeContext,
  sortKey = keyBetween(null, null),
): { project: Project; budget: Budget | null } {
  const billingType = validBillingType(input.billingType ?? 'hourly')
  const project: Project = {
    ...syncFields(ctx),
    clientId: input.clientId,
    name: validName(input.name),
    sortKey,
    hourlyRateCents: validRate(input.hourlyRateCents),
    billableByDefault: input.billableByDefault,
    archived: false,
    billingType,
  }
  const terms = validBudgetTerms(input.budget ?? null, billingType)
  return {
    project,
    budget: !hasBudget(terms, billingType) ? null : newBudget(project.id, 0, terms, ctx),
  }
}

export function projectPatch(edits: ProjectEdits, ctx: ChangeContext): Partial<Project> {
  const patch: Partial<Project> = stamp(ctx)
  if (edits.name !== undefined) patch.name = validName(edits.name)
  if (edits.hourlyRateCents !== undefined) patch.hourlyRateCents = validRate(edits.hourlyRateCents)
  if (edits.billableByDefault !== undefined) patch.billableByDefault = edits.billableByDefault
  if (edits.archived !== undefined) patch.archived = edits.archived
  if (edits.billingType !== undefined) patch.billingType = validBillingType(edits.billingType)
  return patch
}

export type BudgetChange =
  { kind: 'insert'; budget: Budget } | { kind: 'update'; id: string; patch: Partial<Budget> }

export interface BudgetChangeInput {
  projectId: string
  /** The project's billing type after the save. */
  billingType: BillingType
  /** True when the save also switches the project between hourly and fixed-fee. */
  billingTypeChanged: boolean
  /** With a switch to a one-off budget: count the time already tracked toward it. */
  countEarlierTime?: boolean
  /** The project's current record (budgetAt now), if any. */
  current: Budget | null
  /** The terms being saved; null = no budget, undefined = unchanged. */
  terms: BudgetTerms | null | undefined
  /** For the current period of a rolling budget. */
  zone: string
  /** The end of the latest month whose overage is billed (billedOverageEnd), or 0. */
  billedUntil: number
}

/**
 * Saving a project's budget terms, following the history rules in planBudgetEdit.
 * A project's first record covers all its time. A fixed-fee project must end up
 * with a fee. Returns null when nothing needs saving.
 */
export function budgetChange(input: BudgetChangeInput, ctx: ChangeContext): BudgetChange | null {
  const { current } = input
  // Unchanged terms are re-checked too: a project becoming fixed-fee needs its fee.
  const next = validBudgetTerms(
    input.terms === undefined ? current : input.terms,
    input.billingType,
  )
  const plan = planBudgetEdit({
    current,
    next,
    billingType: input.billingType,
    billingTypeChanged: input.billingTypeChanged,
    countEarlierTime: input.countEarlierTime,
    billedUntil: input.billedUntil,
    now: ctx.now,
    zone: input.zone,
  })
  switch (plan.kind) {
    case 'none':
      return null
    case 'update':
      return { kind: 'update', id: current!.id, patch: { ...next, ...stamp(ctx) } }
    case 'insert':
      return { kind: 'insert', budget: newBudget(input.projectId, plan.startsAt, next, ctx) }
  }
}

/**
 * Count Earlier Time (SPEC.md §6 "History"): the project's one-off budget counts
 * from where the one-off budget before it started (or from the project's first
 * time), and that earlier record is removed. `records` are the project's.
 */
export function countEarlierTime(
  records: readonly Budget[],
  billingType: BillingType,
  ctx: ChangeContext,
): BudgetChange[] {
  const merge = earlierTimeMerge(records, billingType, ctx.now)
  if (!merge) {
    throw new StintError('invalid-budget', 'This budget can’t count earlier time.')
  }
  const changes: BudgetChange[] = [
    { kind: 'update', id: merge.current.id, patch: { startsAt: merge.from, ...stamp(ctx) } },
  ]
  if (merge.previous) {
    changes.push({
      kind: 'update',
      id: merge.previous.id,
      patch: { deletedAt: ctx.now, ...stamp(ctx) },
    })
  }
  return changes
}

/** What Restart Budget may change: the cap, and a fixed-fee project's fee. */
export type BudgetRestart = Pick<BudgetTerms, 'capMinutes' | 'capCents' | 'feeCents'>

/**
 * Restart Budget (SPEC.md §6 "History"): a one-off budget starts again from now,
 * with the same terms or a new cap and fee. Earlier time stays with the previous record.
 */
export function restartBudget(
  input: {
    projectId: string
    billingType: BillingType
    current: Budget | null
    changes: BudgetRestart
  },
  ctx: ChangeContext,
): Budget {
  const { current, billingType } = input
  if (!current || current.period !== 'total' || !hasBudget(current, billingType)) {
    throw new StintError('invalid-budget', 'Only a one-off budget can be restarted.')
  }
  const next = validBudgetTerms({ ...budgetTerms(current), ...input.changes }, billingType)
  if (!hasBudget(next, billingType)) throw new StintError('invalid-budget', 'Enter the budget.')
  return newBudget(input.projectId, ctx.now, next, ctx)
}

function newBudget(
  projectId: string,
  startsAt: number,
  terms: BudgetTerms,
  ctx: ChangeContext,
): Budget {
  return { ...budgetTerms(terms), ...syncFields(ctx), projectId, startsAt }
}

function validBillingType(type: BillingType): BillingType {
  if (type !== 'hourly' && type !== 'fixed') {
    throw new StintError('invalid-budget', 'Unknown billing type.')
  }
  return type
}

function stamp(ctx: ChangeContext) {
  return { updatedAt: ctx.now, deviceId: ctx.deviceId }
}

/**
 * Changing a client's currency. Billed time blocks it: batches and billed rates
 * don't record a currency of their own, so past invoices would change with it.
 * Otherwise its projects' rates, money caps and fees keep the amounts as typed
 * ("85.50" stays 85.50), converted to the new currency's minor units where they
 * differ (USD has cents, JPY doesn't). Returns the patches to save.
 */
export function currencyChange(
  client: Pick<Client, 'name' | 'currency'>,
  currency: string,
  projects: readonly Project[],
  budgets: readonly Budget[],
  sessions: readonly Session[],
  ctx: ChangeContext,
): {
  projects: { id: string; patch: Partial<Project> }[]
  budgets: { id: string; patch: Partial<Budget> }[]
} {
  const to = validCurrency(currency)
  const none = { projects: [], budgets: [] }
  if (to === client.currency) return none
  const own = new Set(projects.map((p) => p.id))
  if (sessions.some((s) => own.has(s.projectId) && s.deletedAt === null && isLocked(s))) {
    throw new StintError(
      'has-billed-time',
      `${client.name} has billed time in ${client.currency}, so its currency can't change: ` +
        `past invoices would change too. Add a new client for ${to} instead.`,
    )
  }
  const scale = 10 ** (currencyDigits(to) - currencyDigits(client.currency))
  if (scale === 1) return none
  // Amounts that must stay above zero.
  const positive = (cents: number) => Math.max(1, Math.round(cents * scale))
  return {
    projects: projects
      .filter((p) => p.hourlyRateCents !== null)
      .map((p) => ({
        id: p.id,
        patch: { hourlyRateCents: Math.round(p.hourlyRateCents! * scale), ...stamp(ctx) },
      })),
    budgets: budgets
      .filter((b) => own.has(b.projectId) && (b.capCents !== null || b.feeCents !== null))
      .map((b) => ({
        id: b.id,
        patch: {
          ...(b.capCents !== null ? { capCents: positive(b.capCents) } : {}),
          ...(b.feeCents !== null ? { feeCents: positive(b.feeCents) } : {}),
          ...stamp(ctx),
        },
      })),
  }
}

function syncFields(ctx: ChangeContext) {
  return {
    id: (ctx.newId ?? defaultNewId)(),
    createdAt: ctx.now,
    updatedAt: ctx.now,
    deviceId: ctx.deviceId,
    deletedAt: null,
  }
}

function validName(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0) throw new StintError('invalid-name', 'Name is required.')
  if (trimmed.length > MAX_NAME) {
    throw new StintError('invalid-name', `Name must be ${MAX_NAME} characters or fewer.`)
  }
  return trimmed
}

function validColor(color: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) {
    throw new StintError('invalid-color', 'Color must be a hex value like #3366cc.')
  }
  return color.toLowerCase()
}

function validRate(cents: number | null): number | null {
  if (cents === null) return null
  if (!Number.isInteger(cents) || cents < 0 || cents > MAX_RATE_CENTS) {
    throw new StintError('invalid-rate', 'Rate must be a positive amount.')
  }
  return cents
}

function validCurrency(code: string): string {
  if (!isSupportedCurrency(code)) {
    throw new StintError('invalid-currency', `${code} isn't a supported currency code.`)
  }
  return code
}
