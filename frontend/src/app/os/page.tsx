'use client'

import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Clock, LayoutTemplate, Network } from 'lucide-react'
import { ThemeToggle } from '@/lib/components/theme-toggle'
import { AIChatWidget, ActionModal, AskAgentButton, AskAgentPopup, BlueprintPickerModal, ConfirmModal, CreateOperationModal, EditStateModal, SpotlightWidget, SpotlightCodePrompt, useSpotlightReveal, useAskAgent, UserSettingsWidget } from '@/lib/components'
import { ScillionMark } from '@/lib/components/scillion-mark'
import { CausalField } from '@/lib/components/causal-field'
import { MasterModelGraph } from '@/lib/components/master-model-graph'
import {
  approveAction,
  duplicateState,
  getActions,
  getCheckpoints,
  getOperations,
  getParameters,
  getSimulation,
  getStates,
  rejectAction,
  deleteState,
} from '@/lib/api'
import { getAccessToken, clearAccessToken, useUnitSymbols, unitSymbol } from '@/lib/utils'
import type {
  ActionRead,
  CheckpointItem,
  NotificationEvent,
  ParameterRead,
  SimulationSummary,
  StateRead,
} from '@/lib/api/types.gen'

/* ── helpers ─────────────────────────────────────────── */

function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const diffMs = Date.now() - new Date(iso).getTime()
  const hours = diffMs / 3_600_000
  if (hours < 1) return `${Math.max(1, Math.round(diffMs / 60_000))}m ago`
  if (hours < 24) return `${Math.round(hours)}h ago`
  if (hours < 48) return '1d ago'
  return `${Math.floor(hours / 24)}d ago`
}

type CheckpointTone = 'red' | 'green' | 'amber' | 'blue' | 'neutral'
type CheckpointBadge = { label: string; tone: CheckpointTone; icon: string }

/**
 * How each notification event is badged. Keyed by the backend-generated `NotificationEvent`, so
 * this map is exhaustive: if the backend (services/notifications.py) adds an event, TypeScript
 * fails here until it is mapped. `icon` is a tabler class, except 'network' → the lucide <Network>.
 */
const CHECKPOINT_EVENT_BADGES: Record<NotificationEvent, CheckpointBadge> = {
  anomaly:             { label: 'Anomaly',        tone: 'red',     icon: 'ti-alert-triangle' },
  operation_completed: { label: 'Run complete',   tone: 'green',   icon: 'ti-circle-check' },
  step_completed:      { label: 'Progress',       tone: 'neutral', icon: 'ti-circle-dot' },
  action_proposed:     { label: 'Action',         tone: 'amber',   icon: 'ti-bolt' },
  action_created:      { label: 'Action',         tone: 'amber',   icon: 'ti-bolt' },
  action_approved:     { label: 'Action approved', tone: 'green',  icon: 'ti-circle-check' },
  action_rejected:     { label: 'Action rejected', tone: 'neutral', icon: 'ti-ban' },
  action_executed:     { label: 'Action ran',     tone: 'green',   icon: 'ti-circle-check' },
  action_blocked:      { label: 'Action blocked', tone: 'red',     icon: 'ti-ban' },
  action_failed:       { label: 'Action failed',  tone: 'red',     icon: 'ti-alert-circle' },
  agent_action:        { label: 'Agent action',   tone: 'amber',   icon: 'ti-sparkles' },
  source_synced:       { label: 'Data synced',    tone: 'blue',    icon: 'ti-refresh' },
  source_file_added:   { label: 'Source file attached',  tone: 'neutral',    icon: 'ti-paperclip' },
}

/** Fallback badges by the server-computed `kind`, used when there is no notification event. */
const CHECKPOINT_KIND_BADGES: Record<string, CheckpointBadge> = {
  operation:  { label: 'Operation',  tone: 'blue',    icon: 'network' },
  simulation: { label: 'Simulation', tone: 'neutral', icon: 'ti-activity' },
}

/**
 * The badge that titles a checkpoint. A rich notification event wins; otherwise we fall back to
 * the structural `kind` (operation vs one-off simulation).
 */
function checkpointBadge(checkpoint: CheckpointItem): CheckpointBadge {
  const event = checkpoint.notification_data?.event
  if (event && CHECKPOINT_EVENT_BADGES[event]) return CHECKPOINT_EVENT_BADGES[event]
  return CHECKPOINT_KIND_BADGES[checkpoint.kind] ?? { label: 'Event', tone: 'neutral', icon: 'ti-point' }
}

/**
 * The one-line detail under the header. A real notification message wins (and may be long →
 * expandable); otherwise we synthesize a concise status descriptor so the row is never the
 * useless "Event recorded" filler (e.g. "Completed · 10 steps", "Running · step 3/24").
 */
function checkpointDetail(checkpoint: CheckpointItem): { text: string; expandable: boolean } {
  const message = checkpoint.notification_data?.message
  if (typeof message === 'string' && message.trim()) return { text: message, expandable: true }
  const status = checkpoint.status || 'recorded'
  const label = status.charAt(0).toUpperCase() + status.slice(1)
  if (checkpoint.kind === 'operation' && checkpoint.steps > 0) {
    return { text: `${label} · step ${checkpoint.current_step ?? 0}/${checkpoint.steps}`, expandable: false }
  }
  if (checkpoint.steps > 0) return { text: `${label} · ${checkpoint.steps} steps`, expandable: false }
  return { text: label, expandable: false }
}

/** Route a checkpoint to exactly its source: an operation event (has operation_id) or an operation
 *  row → the operation page; a finished one-off simulation → its results modal on the playground;
 *  otherwise the model. */
function checkpointHref(checkpoint: CheckpointItem): string {
  const operationId = checkpoint.notification_data?.operation_id
  if (typeof operationId === 'number') return `/dashboard/operations/${operationId}`
  if (checkpoint.kind === 'operation') return `/dashboard/operations/${checkpoint.id}`
  if (checkpoint.kind === 'simulation') return `/dashboard/${checkpoint.state_id}/playground?simulation=${checkpoint.id}`
  return `/dashboard/${checkpoint.state_id}`
}

function operationStatusClass(status: string): string {
  if (status === 'running') return 'running'
  if (status === 'completed') return 'ran'
  return 'scheduled'
}

function operationStatusLabel(status: string): string {
  if (status === 'running') return 'running'
  if (status === 'completed') return 'ran'
  return 'scheduled'
}


/* ── Checkpoint ask-agent button ─────────────────────── */

function CheckpointAskAgentBtn({ stateId, message }: { stateId: number; message: string }) {
  const { open, activate, deactivate } = useAskAgent()
  return (
    <>
      <span onClick={e => { e.preventDefault(); e.stopPropagation() }}>
        <AskAgentButton onClick={activate} title="Ask agent about this checkpoint" />
      </span>
      {open && (
        <AskAgentPopup
          stateId={stateId}
          sessionId={`checkpoint-${stateId}`}
          message={message}
          zIndex={600}
          onClose={deactivate}
        />
      )}
    </>
  )
}

/* ── Checkpoint outcome visuals ───────────────────────── */

/** Compact human number: 110418916.67 → "110.4M", 135.8 → "135.8", 0.0034 → "3.4e-3". */
function formatValue(v: number): string {
  if (!Number.isFinite(v)) return String(v)
  const abs = Math.abs(v)
  const trim = (s: string) => s.replace(/\.?0+$/, '')
  if (abs >= 1e12) return trim((v / 1e12).toFixed(2)) + 'T'
  if (abs >= 1e9)  return trim((v / 1e9).toFixed(2)) + 'B'
  if (abs >= 1e6)  return trim((v / 1e6).toFixed(2)) + 'M'
  if (abs >= 1e3)  return trim((v / 1e3).toFixed(2)) + 'K'
  if (abs === 0)   return '0'
  if (abs < 0.01)  return v.toExponential(1)
  return trim(v.toFixed(2))
}

/** One outcome parameter as a little card. Scalars show the value directly; arrays (n-dimensional
 *  models) collapse to a shape chip and expand on click to the actual values, each labeled by its
 *  dimension / axis name (1D → list, 2D → matrix). No summary — the real values. */
function ParameterCard({ name, value, labels, symbol }: { name: string; value: number | unknown[]; labels?: unknown; symbol?: string }) {
  const [open, setOpen] = useState(false)
  const format = (v: unknown) => (typeof v === 'number' ? formatValue(v) : String(v))

  if (!Array.isArray(value)) {
    return (
      <div className="cp-param">
        <div className="cp-param-name" title={name}>{name}{symbol ? <span className="cp-param-unit"> ({symbol})</span> : null}</div>
        <div className="cp-param-value">{format(value)}</div>
      </div>
    )
  }

  const rows = value
  const is2D = rows.length > 0 && Array.isArray(rows[0])
  // labels: string[] for 1D (name per index) · string[][] = [rowLabels, colLabels] for 2D
  const nested = Array.isArray(labels) && Array.isArray((labels as unknown[])[0])
  const flat = Array.isArray(labels) && !nested ? (labels as string[]) : null
  const rowLabels = nested ? (labels as string[][])[0] : null
  const colLabels = nested ? (labels as string[][])[1] : null

  return (
    <div className={`cp-param expandable${open ? ' open' : ''}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(o => !o) }}>
      <div className="cp-param-head">
        <span className="cp-param-name" title={name}>{name}{symbol ? <span className="cp-param-unit"> ({symbol})</span> : null}</span>
        <i className={`ti ti-chevron-${open ? 'up' : 'down'} cp-param-caret`} aria-hidden="true"></i>
      </div>
      {open && (is2D ? (
        <table className="cp-param-matrix">
          <tbody>
            <tr>
              <th></th>
              {(rows[0] as unknown[]).map((_, c) => <th key={c}>{colLabels?.[c] ?? `${c + 1}`}</th>)}
            </tr>
            {rows.map((row, r) => (
              <tr key={r}>
                <th title={rowLabels?.[r]}>{rowLabels?.[r] ?? `${r + 1}`}</th>
                {(row as unknown[]).map((v, c) => <td key={c}>{format(v)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="cp-param-list">
          {rows.map((v, i) => (
            <div key={i} className="cp-param-item">
              <span className="cp-param-dim" title={flat?.[i] ?? `dim ${i + 1}`}>{flat?.[i] ?? `dim ${i + 1}`}</span>
              <span className="cp-param-cellv">{format(v)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

/* ── Checkpoint card ──────────────────────────────────── */
/**
 * One checkpoint, rendered as a grouped card: a header (event badge · model · time),
 * the full message (clamped to 2 lines, expandable via "more"), and the ask-agent action.
 * Shared by the desktop panel and the mobile modal so both stay in sync.
 */
function CheckpointCard({
  checkpoint,
  expanded,
  onToggleExpand,
  onNavigate,
}: {
  checkpoint: CheckpointItem
  expanded: boolean
  onToggleExpand: () => void
  onNavigate: () => void
}) {
  const badge = checkpointBadge(checkpoint)
  const detail = checkpointDetail(checkpoint)
  // Real models can carry 60-120 parameters — preview a handful and let the user expand the rest so a
  // single checkpoint never floods the feed.
  const [showAllParameters, setShowAllParameters] = useState(false)
  const parameterPreviewCount = 8
  // Structured outcome values (scalars, or per-dimension arrays for n-dimensional models) — rendered
  // as visual cards, so we strip the raw "name = [...]" dump out of the text detail when present.
  const rawParameters = checkpoint.parameters as Record<string, unknown> | undefined
  const dimensionLabels = checkpoint.labels
  const parameterUnits = checkpoint.units as Record<string, string> | undefined
  const unitSymbols = useUnitSymbols()
  const parameters: [string, number | unknown[]][] = rawParameters
    ? (Object.entries(rawParameters).filter(([, v]) =>
        typeof v === 'number' || Array.isArray(v)
      ) as [string, number | unknown[]][])
    : []
  let detailText = detail.text
  if (parameters.length > 0) {
    const cut = Math.min(...parameters.map(([name]) => {
      const index = detailText.indexOf(`${name} =`)
      return index < 0 ? Infinity : index
    }))
    if (Number.isFinite(cut) && cut > 0) detailText = detailText.slice(0, cut).replace(/[\s.,]+$/, '').trim()
  }
  const agentPrompt = `I got a "${badge.label}" checkpoint from model "${checkpoint.state_name}": "${detail.text}". Can you suggest next steps?`
  // Only real notification messages are long enough to clamp; status descriptors are short.
  const isLong = detail.expandable && detailText.length > 90
  const absoluteTime = checkpoint.created_at ? new Date(checkpoint.created_at).toLocaleString() : undefined
  return (
    <Link
      href={checkpointHref(checkpoint)}
      className="cp-card"
      style={{ textDecoration: 'none' }}
      onClick={onNavigate}
    >
      <span className={`cp-bar ${badge.tone}`} aria-hidden="true"></span>
      <div className="cp-body">
        <div className="cp-top">
          <span className="cp-model" title={checkpoint.state_name}>{checkpoint.state_name}</span>
          <span className="cp-time" title={absoluteTime}>{relativeTime(checkpoint.created_at)}</span>
        </div>
        {detailText && <div className={`cp-detail${isLong && !expanded ? ' clamped' : ''}`}>{detailText}</div>}
        {parameters.length > 0 && (
          <div className="cp-params">
            {(showAllParameters ? parameters : parameters.slice(0, parameterPreviewCount)).map(([name, value]) =>
              <ParameterCard key={name} name={name} value={value} labels={dimensionLabels} symbol={unitSymbol(parameterUnits?.[name], unitSymbols)} />)}
            {parameters.length > parameterPreviewCount && (
              <button
                type="button"
                className="cp-params-more"
                onClick={e => { e.preventDefault(); e.stopPropagation(); setShowAllParameters(v => !v) }}
              >
                {showAllParameters ? 'Show less' : `+${parameters.length - parameterPreviewCount} more`}
              </button>
            )}
          </div>
        )}
        <div className="cp-foot">
          <span className={`cp-kind ${badge.tone}`}>
            {badge.icon === 'network'
              ? <Network size={10} strokeWidth={2} style={{ color: 'var(--blue)' }} aria-hidden="true" />
              : <i className={`ti ${badge.icon}`} aria-hidden="true"></i>}
            {badge.label}
          </span>
          {isLong && (
            <button
              type="button"
              className="cp-more"
              onClick={e => { e.preventDefault(); e.stopPropagation(); onToggleExpand() }}
            >
              {expanded ? 'less' : 'more'}
            </button>
          )}
          <span style={{ marginLeft: 'auto' }}>
            <CheckpointAskAgentBtn stateId={checkpoint.state_id} message={agentPrompt} />
          </span>
        </div>
      </div>
    </Link>
  )
}

/* ── Loading skeleton ─────────────────────────────────── */

function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div style={{ padding: '6px 0' }}>
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="skeleton-row" style={{ width: `${72 + (index % 3) * 9}%` }} />
      ))}
    </div>
  )
}

/* ── Operation row — expands inline to show current values (fetched on demand) ── */

function OperationRow({ operation }: { operation: SimulationSummary }) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [details, setDetails] = useState<{ parameters: [string, number | unknown[]][]; labels: unknown; units?: Record<string, string> } | null>(null)
  const unitSymbols = useUnitSymbols()

  const statusClass = operationStatusClass(operation.status)
  const statusLabel = operationStatusLabel(operation.status)
  const dotColor = statusClass === 'running' ? 'green' : 'dim'
  const previewCount = 6
  const progressPct = operation.steps > 0 ? Math.min(100, ((operation.current_step ?? 0) / operation.steps) * 100) : 0

  async function toggle() {
    const next = !open
    setOpen(next)
    if (next && !details && !loading) {
      setLoading(true)
      try {
        const res = await getSimulation({ path: { simulation_id: operation.id } })
        const results = (res.data?.results ?? {}) as { parameters?: Record<string, unknown>; labels?: unknown; units?: Record<string, string> }
        const parameters = Object.entries(results.parameters ?? {}).filter(([, v]) => typeof v === 'number' || Array.isArray(v)) as [string, number | unknown[]][]
        setDetails({ parameters, labels: results.labels, units: results.units })
      } catch {
        setDetails({ parameters: [], labels: undefined })
      } finally {
        setLoading(false)
      }
    }
  }

  return (
    <div className="op-row">
      <div className="op-item" onClick={toggle} role="button" tabIndex={0}>
        <div className="op-name">
          <i className={`ti ti-chevron-${open ? 'up' : 'down'} op-caret`} aria-hidden="true"></i>
          <Network size={11} strokeWidth={1.8} aria-hidden="true" />
          {operation.name ?? `Run #${operation.id}`}
        </div>
        <div className="op-schedule">{relativeTime(operation.created_at)}</div>
        <div className={`op-status ${statusClass}`}>
          <span className={`dot ${dotColor}`} style={{ width: '4px', height: '4px' }}></span>
          {statusLabel}
        </div>
      </div>
      {open && (
        <div className="op-detail">
          {operation.steps > 0 && (
            <div className="op-progress">
              <span className="op-progress-label">step {operation.current_step ?? 0}/{operation.steps}</span>
              <div className="op-progress-bar"><div className="op-progress-fill" style={{ width: `${progressPct}%` }} /></div>
            </div>
          )}
          {loading ? (
            <div className="empty-state">Loading values…</div>
          ) : !details || details.parameters.length === 0 ? (
            <div className="empty-state">No values yet</div>
          ) : (
            <div className="cp-params">
              {(showAll ? details.parameters : details.parameters.slice(0, previewCount)).map(([name, value]) => (
                <ParameterCard key={name} name={name} value={value} labels={details.labels} symbol={unitSymbol(details.units?.[name], unitSymbols)} />
              ))}
              {details.parameters.length > previewCount && (
                <button type="button" className="cp-params-more" onClick={(e) => { e.stopPropagation(); setShowAll(v => !v) }}>
                  {showAll ? 'Show less' : `+${details.parameters.length - previewCount} more`}
                </button>
              )}
            </div>
          )}
          <Link href={`/dashboard/operations/${operation.id}`} className="op-open" onClick={(e) => e.stopPropagation()}>
            <i className="ti ti-external-link" aria-hidden="true"></i>
            Open operation
          </Link>
        </div>
      )}
    </div>
  )
}

/* ── component ───────────────────────────────────────── */

export default function OSPage() {
  const router = useRouter()
  const spotlight = useSpotlightReveal()
  const [loaded, setLoaded] = useState(false)
  const [states, setStates] = useState<StateRead[]>([])
  const [checkpoints, setCheckpoints] = useState<CheckpointItem[]>([])
  const [allActions, setAllActions] = useState<ActionRead[]>([])
  const [operations, setOperations] = useState<SimulationSummary[]>([])
  const [featuredState, setFeaturedState] = useState<StateRead | null>(null)
  const [expandedModelId, setExpandedModelId] = useState<number | null>(null)
  const [modelParamsCache, setModelParamsCache] = useState<Record<number, ParameterRead[]>>({})
  const [loadingModelId, setLoadingModelId] = useState<number | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [agentTrigger, setAgentTrigger] = useState(0)
  const [agentMessage, setAgentMessage] = useState('')
  const [creatingState, setCreatingState] = useState(false)
  const [creatingOperation, setCreatingOperation] = useState(false)
  const [creatingActionForOperationId, setCreatingActionForOperationId] = useState<number | null>(null)
  const [expandedParamGroup, setExpandedParamGroup] = useState<Record<number, string | null>>({})
  const [modelsExpanded, setModelsExpanded] = useState(false)
  const [opsExpanded, setOpsExpanded] = useState(false)
  const [actionsExpanded, setActionsExpanded] = useState(false)
  const [checkpointDateFilter, setCheckpointDateFilter] = useState<'today' | '7d' | '30d' | 'all'>('all')
  const [checkpointSearch, setCheckpointSearch] = useState('')
  const [checkpointModelFilter, setCheckpointModelFilter] = useState<string>('all')
  const [expandedCheckpoints, setExpandedCheckpoints] = useState<Set<number>>(new Set())
  const toggleCheckpointExpand = (id: number) => setExpandedCheckpoints(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  const [editingState, setEditingState] = useState<StateRead | null>(null)
  const [deletingState, setDeletingState] = useState<StateRead | null>(null)
  const [checkpointsModalOpen, setCheckpointsModalOpen] = useState(false)
  const [blueprintsOpen, setBlueprintsOpen] = useState(false)
  const [showGraphBg, setShowGraphBg] = useState(false)

  useEffect(() => {
    setShowGraphBg(localStorage.getItem('scillion_master_graph_bg') === '1')
  }, [])

  const toggleGraphBg = () => setShowGraphBg(prev => {
    const next = !prev
    localStorage.setItem('scillion_master_graph_bg', next ? '1' : '0')
    return next
  })

  const toggleModelExpand = async (stateId: number) => {
    if (expandedModelId === stateId) { setExpandedModelId(null); return }
    setExpandedModelId(stateId)
    if (modelParamsCache[stateId]) return
    setLoadingModelId(stateId)
    const token = getAccessToken()
    if (!token) { setLoadingModelId(null); return }
    const result = await getParameters({ query: { state_id: stateId }, headers: { Authorization: `Bearer ${token}` } })
    setModelParamsCache(prev => ({ ...prev, [stateId]: result.data ?? [] }))
    setLoadingModelId(null)
  }

  const askSection = (message: string) => {
    setAgentMessage(message)
    setAgentTrigger(t => t + 1)
  }

  const fetchAll = useCallback(async () => {
    const token = getAccessToken()
    if (!token) { clearAccessToken(); router.replace('/'); return }
    const headers = { Authorization: `Bearer ${token}` }

    const [statesResult, checkpointsResult, operationsResult] = await Promise.all([
      getStates({ headers }),
      getCheckpoints({ query: { limit: 100 }, headers }),
      getOperations({ headers }),
    ])

    if ([statesResult, checkpointsResult, operationsResult].some(r => r.response?.status === 401 || r.response?.status === 403)) {
      clearAccessToken(); router.replace('/'); return
    }

    const statesData = statesResult.data ?? []
    const recentOperations = operationsResult.data ?? []
    setStates(statesData)
    setCheckpoints(checkpointsResult.data ?? [])
    setOperations(recentOperations)
    setLoaded(true)

    const actionResults = await Promise.all(
      recentOperations.map(operation =>
        getActions({ path: { operation_id: operation.id }, headers }),
      ),
    )
    setAllActions(actionResults.flatMap(result => result.data ?? []))

    // Featured state = most recently opened (or created) state
    const mostRecent = statesData.reduce<StateRead | null>((latest, state) => {
      if (!latest) return state
      const latestDate = new Date(latest.last_opened_at ?? latest.created_at).getTime()
      const stateDate = new Date(state.last_opened_at ?? state.created_at).getTime()
      return stateDate > latestDate ? state : latest
    }, null)

    if (mostRecent) {
      setFeaturedState(mostRecent)
    }

  }, [router])

  useEffect(() => {
    fetchAll()
    const tick = () => { if (!document.hidden) fetchAll() }   // skip refresh while tab is hidden
    const interval = setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)        // refresh immediately on return
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick) }
  }, [fetchAll])

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 640) setSidebarOpen(true)
      else setSidebarOpen(false)
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  const pendingActions = allActions.filter(a => a.status === 'pending')
  const runningOperationsCount = operations.filter(o => o.status === 'running').length
  const checkpoints24h = checkpoints.filter(c => {
    if (!c.created_at) return false
    return Date.now() - new Date(c.created_at).getTime() < 86_400_000
  })
  const checkpointModels = Array.from(new Set(checkpoints.map(c => c.state_name).filter(Boolean))).sort()
  const checkpointQuery = checkpointSearch.trim().toLowerCase()
  const filteredCheckpoints = checkpoints.filter(c => {
    // date
    if (checkpointDateFilter !== 'all') {
      if (!c.created_at) return false
      const ageMs = Date.now() - new Date(c.created_at).getTime()
      if (checkpointDateFilter === 'today' && ageMs >= 86_400_000) return false
      if (checkpointDateFilter === '7d' && ageMs >= 7 * 86_400_000) return false
      if (checkpointDateFilter === '30d' && ageMs >= 30 * 86_400_000) return false
    }
    // model
    if (checkpointModelFilter !== 'all' && c.state_name !== checkpointModelFilter) return false
    // text search — model name, operation name, or notification message
    if (checkpointQuery) {
      const message = (c.notification_data as { message?: string } | null | undefined)?.message ?? ''
      const haystack = `${c.state_name ?? ''} ${c.name ?? ''} ${message}`.toLowerCase()
      if (!haystack.includes(checkpointQuery)) return false
    }
    return true
  })



  const handleApprove = async (actionId: number) => {
    const token = getAccessToken()
    if (!token) return
    await approveAction({ path: { action_id: actionId }, headers: { Authorization: `Bearer ${token}` } })
    fetchAll()
  }

  const handleReject = async (actionId: number) => {
    const token = getAccessToken()
    if (!token) return
    await rejectAction({ path: { action_id: actionId }, headers: { Authorization: `Bearer ${token}` } })
    fetchAll()
  }

  return (
    <>
      <style>{`
@import url('https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=IBM+Plex+Mono:wght@300;400;500&family=Outfit:wght@300;400;500;600&display=swap');

/* ── Design tokens ── */
:root {
  --bg:#F7F5F0; --bg1:#FFFFFF; --bg2:#F2F0EB; --bg3:#EAE7E0; --bg4:#E0DDD5;
  --line:rgba(0,0,0,0.07); --line2:rgba(0,0,0,0.11); --line3:rgba(0,0,0,0.17);
  --ink:#1A1815; --ink2:#5A554E; --ink3:#9A958C; --ink4:#C4BFB6;
  --green:#16A34A; --green-dim:rgba(22,163,74,0.10); --green-glow:rgba(22,163,74,0.20);
  --amber:#B45309; --amber-bg:rgba(180,83,9,0.07); --amber-dim:rgba(180,83,9,0.14);
  --red:#DC2626; --red-bg:rgba(220,38,38,0.07); --red-dim:rgba(220,38,38,0.14);
  --blue:#1D4ED8; --blue-bg:rgba(29,78,216,0.07);
  --radius:5px; --radius2:9px;
  --shadow-xs:0 1px 3px rgba(0,0,0,0.06),0 1px 2px rgba(0,0,0,0.04);
  --shadow-sm:0 2px 8px rgba(0,0,0,0.07),0 1px 3px rgba(0,0,0,0.05);
  --shadow-md:0 4px 16px rgba(0,0,0,0.08),0 2px 6px rgba(0,0,0,0.05);
  --font-mono:'IBM Plex Mono',monospace;
  --font-body:'Outfit',sans-serif;
  --font-display:'Instrument Serif',serif;
  --sidebar-w: 216px;
}

[data-theme="dark"] {
  --bg:#080b16; --bg1:#0d1121; --bg2:#121829; --bg3:#1a2138; --bg4:#222a45;
  --line:rgba(255,255,255,0.07); --line2:rgba(255,255,255,0.11); --line3:rgba(255,255,255,0.18);
  --ink:#e8e9ee; --ink2:#a6aabd; --ink3:#71768f; --ink4:#454b66;
  --green:#34d399; --green-dim:rgba(52,211,153,0.12); --green-glow:rgba(52,211,153,0.22);
  --amber:#fbbf24; --amber-bg:rgba(251,191,36,0.10); --amber-dim:rgba(251,191,36,0.18);
  --red:#f87171; --red-bg:rgba(248,113,113,0.10); --red-dim:rgba(248,113,113,0.18);
  --blue:#60a5fa; --blue-bg:rgba(96,165,250,0.10);
  --shadow-xs:0 1px 3px rgba(0,0,0,0.40),0 1px 2px rgba(0,0,0,0.30);
  --shadow-sm:0 2px 8px rgba(0,0,0,0.45),0 1px 3px rgba(0,0,0,0.35);
  --shadow-md:0 4px 16px rgba(0,0,0,0.50),0 2px 6px rgba(0,0,0,0.40);
}
[data-theme="dark"] .main::before{background-image:radial-gradient(circle,rgba(255,255,255,0.035) 1px,transparent 1px);}
[data-theme="dark"] .chat-send:hover{background:var(--ink2);}

/* ── Page root ── */
.os-page{background:var(--bg);color:var(--ink);font-family:'Outfit',sans-serif;font-size:13px;line-height:1.5;min-height:100vh;-webkit-font-smoothing:antialiased;isolation:isolate;}
.os-graph-bg{position:fixed;inset:0;z-index:-1;pointer-events:none;}
.os-page ::-webkit-scrollbar{width:4px;height:4px;}
.os-page ::-webkit-scrollbar-track{background:transparent;}
.os-page ::-webkit-scrollbar-thumb{background:var(--bg4);border-radius:2px;}

/* ── Layout ── */
.layout{min-height:100vh;}

/* ── Sidebar ── */
.sidebar{
  background:var(--bg1);border-right:1px solid var(--line);
  display:flex;flex-direction:column;
  position:fixed;top:0;left:0;bottom:0;width:var(--sidebar-w);
  z-index:20;box-shadow:var(--shadow-xs);
  transition:transform 0.25s ease, width 0.2s ease;
  overflow:hidden;
}
.sidebar-overlay{
  display:none;position:fixed;inset:0;
  background:rgba(0,0,0,0.38);z-index:19;
  backdrop-filter:blur(2px);
}
.sidebar-logo{padding:18px 18px 0;display:flex;align-items:center;justify-content:space-between;flex-shrink:0;}
.logo-mark{width:26px;height:26px;background:var(--ink);border-radius:5px;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
.logo-mark svg{width:14px;height:14px;}
.logo-text{font-family:var(--font-mono);font-size:12px;font-weight:500;color:var(--ink);letter-spacing:0.05em;white-space:nowrap;transition:opacity 0.15s;}
.sidebar-section{padding:24px 10px 6px;flex-shrink:0;}
.sidebar-label{font-family:var(--font-mono);font-size:8.5px;letter-spacing:0.16em;text-transform:uppercase;color:var(--ink4);padding:0 8px;margin-bottom:5px;white-space:nowrap;transition:opacity 0.15s;}
.sidebar-nav{display:flex;flex-direction:column;gap:1px;}
.nav-item{display:flex;align-items:center;gap:8px;padding:6.5px 9px;border-radius:var(--radius);color:var(--ink3);text-decoration:none;font-size:12.5px;cursor:pointer;transition:all 0.12s;border:1px solid transparent;font-weight:400;white-space:nowrap;}
.nav-item:hover{background:var(--bg2);color:var(--ink);}
.nav-item.active{background:rgba(var(--accent-rgb),0.10);border-color:rgba(var(--accent-rgb),0.20);color:var(--ink);font-weight:500;}
.nav-item .ti{font-size:14px;flex-shrink:0;}
.nav-text{transition:opacity 0.15s;}
.nav-badge{margin-left:auto;background:var(--red-dim);color:var(--red);font-family:var(--font-mono);font-size:9px;padding:1px 5px;border-radius:8px;flex-shrink:0;}
.nav-badge.green{background:var(--green-dim);color:var(--green);}
.nav-badge.amber{background:var(--amber-bg);color:var(--amber);}
.nav-chevron{margin-left:auto;font-size:10px;color:var(--ink4);transition:transform 0.18s;flex-shrink:0;}
.nav-chevron.open{transform:rotate(90deg);}
.nav-sub{display:flex;flex-direction:column;gap:1px;padding-left:10px;margin-top:1px;}
.nav-sub-item{display:flex;align-items:center;gap:7px;padding:4px 9px;border-radius:var(--radius);color:var(--ink3);text-decoration:none;font-size:11.5px;cursor:pointer;transition:all 0.12s;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.nav-sub-item:hover{background:var(--bg2);color:var(--ink);}
.nav-sub-item .ti{font-size:11px;flex-shrink:0;}
.sidebar-bottom{margin-top:auto;padding:14px 10px;border-top:1px solid var(--line);flex-shrink:0;transition:opacity 0.15s;}
.agent-status{display:flex;align-items:center;gap:8px;padding:8px 10px;background:var(--bg2);border-radius:var(--radius2);border:1px solid var(--line);}
.agent-avatar{width:26px;height:26px;background:var(--ink);border-radius:50%;display:flex;align-items:center;justify-content:center;font-family:var(--font-mono);font-size:9px;color:var(--bg1);flex-shrink:0;}
.agent-name{font-size:11.5px;font-weight:500;color:var(--ink);}
.agent-sub{font-family:var(--font-mono);font-size:9px;color:var(--ink3);display:flex;align-items:center;gap:4px;}

/* ── Dot ── */
.dot{width:5px;height:5px;border-radius:50%;flex-shrink:0;}
.dot.green{background:var(--green);box-shadow:0 0 0 2px var(--green-glow);animation:pulse 2.2s infinite;}
.dot.amber{background:var(--amber);}
.dot.red{background:var(--red);}
.dot.dim{background:var(--ink4);}
@keyframes pulse{0%,100%{box-shadow:0 0 0 2px var(--green-glow);}50%{box-shadow:0 0 0 4px rgba(22,163,74,0.08);}}

/* ── Main ── */
.main{margin-left:var(--sidebar-w);display:flex;flex-direction:column;min-width:0;transition:margin-left 0.25s ease;}
.main::before{content:'';position:fixed;inset:0;background-image:radial-gradient(circle,rgba(0,0,0,0.055) 1px,transparent 1px);background-size:24px 24px;pointer-events:none;z-index:0;}

/* ── Topbar ── */
.topbar{background:var(--bg1);border-bottom:1px solid var(--line);padding:0 26px;height:50px;display:flex;align-items:center;gap:12px;position:sticky;top:0;z-index:9;box-shadow:var(--shadow-xs);}
.topbar-title{font-family:var(--font-display);font-size:17px;color:var(--ink);font-style:italic;letter-spacing:-0.01em;white-space:nowrap;}
.topbar-slash{color:var(--ink4);font-size:13px;flex-shrink:0;}
.topbar-sub{font-family:var(--font-mono);font-size:9.5px;color:var(--ink3);letter-spacing:0.06em;white-space:nowrap;}
.topbar-spacer{flex:1;}
.topbar-sync{display:flex;align-items:center;gap:5px;font-family:var(--font-mono);font-size:9px;color:var(--ink3);white-space:nowrap;}
.topbar-btn{display:flex;align-items:center;gap:5px;padding:5px 11px;background:transparent;border:1px solid var(--line2);border-radius:var(--radius);color:var(--ink2);font-size:12px;font-family:var(--font-body);cursor:pointer;transition:all 0.12s;white-space:nowrap;flex-shrink:0;}
.topbar-btn:hover{background:var(--bg2);color:var(--ink);border-color:var(--line3);}
.topbar-btn .ti{font-size:13px;}
.topbar-btn.primary{background:var(--accent);border-color:var(--accent);color:var(--bg-base);font-weight:500;text-decoration:none;box-shadow:0 6px 16px rgba(var(--accent-rgb),0.22);}
.topbar-btn.primary:hover{opacity:0.92;box-shadow:0 8px 20px rgba(var(--accent-rgb),0.30);}
.hamburger-btn{display:flex;align-items:center;justify-content:center;width:32px;height:32px;background:transparent;border:1px solid var(--line2);border-radius:var(--radius);color:var(--ink2);cursor:pointer;flex-shrink:0;transition:all 0.12s;}
.hamburger-btn:hover{background:var(--bg2);color:var(--ink);}
.sidebar-hidden{--sidebar-w:0px;}
.sidebar-hidden .sidebar{transform:translateX(-100%);box-shadow:none;}
.sidebar-hidden .main{margin-left:0;}
.hermes-badge{display:flex;align-items:center;gap:5px;padding:3px 9px;background:var(--green-dim);border:1px solid rgba(22,163,74,0.22);border-radius:5px;flex-shrink:0;}

/* ── Content ── */
.content{padding:22px 26px 52px;display:flex;flex-direction:column;gap:16px;position:relative;z-index:1;}

/* ── Stat strip ── */
.stat-strip{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;}
.stat-card{background:var(--bg1);border:1px solid var(--line);border-radius:var(--radius2);padding:14px 15px;display:flex;flex-direction:column;gap:5px;box-shadow:var(--shadow-xs);transition:box-shadow 0.15s,border-color 0.15s;}
.stat-card:hover{box-shadow:var(--shadow-sm);border-color:var(--line2);}
.stat-header{display:flex;align-items:center;justify-content:space-between;color:var(--ink3);}
.stat-label{font-family:var(--font-mono);font-size:8.5px;letter-spacing:0.12em;text-transform:uppercase;}
.stat-icon{font-size:13px;}
.stat-value{font-family:var(--font-mono);font-size:24px;font-weight:500;color:var(--ink);letter-spacing:-0.03em;line-height:1;}
.stat-value.green{color:var(--green);}
.stat-value.amber{color:var(--amber);}
.stat-value.red{color:var(--red);}
.stat-delta{font-family:var(--font-mono);font-size:9.5px;color:var(--ink3);}

/* ── Macro strip ── */
.macro-strip{background:var(--bg1);border:1px solid var(--line);border-radius:var(--radius2);overflow:hidden;box-shadow:var(--shadow-xs);}
.macro-header{padding:9px 16px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;background:var(--bg2);gap:8px;}
.checkpoint-col-desktop{display:block;}
.checkpoint-mobile-btn{display:none;}
.checkpoint-modal-backdrop{display:none;position:fixed;inset:0;z-index:400;background:rgba(0,0,0,0.45);align-items:center;justify-content:center;padding:24px;}
.checkpoint-modal-sheet{width:100%;max-width:420px;max-height:75vh;background:var(--bg1);border-radius:var(--radius-lg);box-shadow:0 24px 64px rgba(0,0,0,0.35);overflow:hidden;display:flex;flex-direction:column;}
.macro-title{font-family:var(--font-mono);font-size:8.5px;letter-spacing:0.14em;text-transform:uppercase;color:var(--ink3);display:flex;align-items:center;gap:5px;white-space:nowrap;}
.regime-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:4px;font-family:var(--font-mono);font-size:9px;background:var(--amber-bg);border:1px solid rgba(180,83,9,0.22);color:var(--amber);white-space:nowrap;flex-shrink:0;}
.macro-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;}
.macro-body{display:grid;grid-template-columns:repeat(7,1fr);min-width:560px;}
.macro-cell{padding:11px 14px;border-right:1px solid var(--line);display:flex;flex-direction:column;gap:3px;}
.macro-cell:last-child{border-right:none;}
.macro-cell-label{font-family:var(--font-mono);font-size:8px;letter-spacing:0.1em;text-transform:uppercase;color:var(--ink3);}
.macro-cell-value{font-family:var(--font-mono);font-size:15px;font-weight:500;color:var(--ink);letter-spacing:-0.02em;}
.macro-cell-value.green{color:var(--green);}
.macro-cell-value.amber{color:var(--amber);}
.macro-cell-value.red{color:var(--red);}
.macro-cell-sub{font-family:var(--font-mono);font-size:8.5px;color:var(--ink3);}

/* ── Three-col grid ── */
.three-col{display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:14px;align-items:start;}
.ops-col{display:flex;flex-direction:column;gap:12px;}
.model-cards-col{display:flex;flex-direction:column;gap:8px;}
.panel{min-height:80px;}

/* ── Panel ── */
.panel{background:var(--bg1);border:1px solid var(--line);border-radius:var(--radius2);overflow:hidden;box-shadow:var(--shadow-xs);}
.panel-header{display:flex;align-items:center;justify-content:space-between;padding:11px 15px;border-bottom:1px solid var(--line);background:var(--bg2);}
.panel-title{display:flex;align-items:center;gap:7px;font-size:11.5px;font-weight:600;color:var(--ink);letter-spacing:-0.01em;text-decoration:none;transition:color 0.12s;}
.panel-title:hover{color:var(--ink2);}
.panel-title .ti{font-size:13px;color:var(--ink3);}
.panel-action{font-family:var(--font-mono);font-size:9px;color:var(--ink3);cursor:pointer;display:flex;align-items:center;gap:3px;text-decoration:none;transition:color 0.12s;}
.panel-action:hover{color:var(--ink2);}
.panel-wrap{position:relative;}
.agent-chip{position:absolute;top:-9px;right:10px;background:var(--bg1);border:1px solid color-mix(in srgb,var(--accent) 35%,transparent);color:var(--accent);border-radius:6px;padding:2px 7px;font-size:11px;line-height:1.4;cursor:pointer;transition:all 0.12s;z-index:2;box-shadow:0 1px 4px rgba(0,0,0,0.08);}
.agent-chip:hover{background:color-mix(in srgb,var(--accent) 8%,transparent);border-color:color-mix(in srgb,var(--accent) 55%,transparent);}

/* ── Checkpoints (mirrors .action-item: accent bar · title · desc · source meta) ── */
.cp-card{display:flex;gap:10px;padding:11px 15px;border-bottom:1px solid var(--line);transition:background 0.12s;cursor:pointer;}
.cp-card:last-child{border-bottom:none;}
.cp-card:hover{background:var(--bg2);}
.cp-bar{width:3px;border-radius:2px;flex-shrink:0;align-self:stretch;min-height:18px;background:var(--ink4);}
.cp-bar.red{background:var(--red);}
.cp-bar.green{background:var(--green);}
.cp-bar.amber{background:var(--amber);}
.cp-bar.blue{background:var(--blue);}
.cp-body{flex:1;min-width:0;}
.cp-top{display:flex;align-items:baseline;gap:8px;}
.cp-model{flex:1;min-width:0;font-size:11.5px;font-weight:600;color:var(--ink);letter-spacing:-0.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.cp-time{font-family:var(--font-mono);font-size:9px;color:var(--ink4);flex-shrink:0;white-space:nowrap;}
.cp-detail{font-size:11px;color:var(--ink2);line-height:1.45;margin-top:2px;white-space:pre-wrap;word-break:break-word;}
.cp-detail.clamped{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
/* outcome parameter cards */
.cp-params{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;}
.cp-params-more{align-self:center;background:transparent;border:1px dashed var(--line2);border-radius:8px;padding:5px 10px;font-family:var(--font-mono);font-size:8px;text-transform:uppercase;letter-spacing:0.05em;color:var(--ink3);cursor:pointer;transition:color 0.12s,border-color 0.12s;}
.cp-params-more:hover{color:var(--accent);border-color:var(--accent);}
.cp-param{background:var(--bg2);border:1px solid var(--line);border-radius:8px;padding:5px 9px;min-width:70px;}
.cp-param.expandable{cursor:pointer;transition:border-color 0.12s,background 0.12s;}
.cp-param.expandable:hover{border-color:var(--line2);background:var(--bg3);}
.cp-param-name{font-family:var(--font-mono);font-size:8px;color:var(--ink3);text-transform:uppercase;letter-spacing:0.05em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px;}
.cp-param-value{font-size:13px;font-weight:600;color:var(--ink);letter-spacing:-0.01em;margin-top:1px;}
.cp-param-unit{color:var(--ink3);font-weight:400;}
.cp-param-head{display:flex;align-items:center;gap:5px;}
.cp-param-caret{font-size:12px;color:var(--ink3);flex-shrink:0;margin-left:auto;}
.cp-param.expandable:hover .cp-param-caret{color:var(--accent);}
.cp-param.open .cp-param-name{white-space:normal;overflow:visible;max-width:none;}
/* 1D → labeled list */
.cp-param-list{display:flex;flex-direction:column;gap:2px;margin-top:6px;min-width:110px;max-height:160px;overflow-y:auto;scroll-behavior:smooth;overscroll-behavior:contain;scrollbar-width:thin;padding-right:4px;}
.cp-param-item{display:flex;align-items:baseline;justify-content:space-between;gap:10px;}
.cp-param-dim{font-family:var(--font-mono);font-size:8.5px;color:var(--ink3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:96px;}
.cp-param-cellv{font-family:var(--font-mono);font-size:9.5px;font-weight:600;color:var(--ink);white-space:nowrap;}
/* 2D → labeled matrix */
.cp-param-matrix{margin-top:6px;border-collapse:collapse;font-family:var(--font-mono);font-size:8.5px;display:block;max-height:160px;overflow:auto;scroll-behavior:smooth;overscroll-behavior:contain;scrollbar-width:thin;}
.cp-param-matrix th{color:var(--ink3);font-weight:500;padding:1px 5px;text-align:right;white-space:nowrap;}
.cp-param-matrix td{color:var(--ink);padding:1px 5px;text-align:right;white-space:nowrap;}
/* thin, subtle scrollbars for the expanded value dropdowns */
.cp-param-list::-webkit-scrollbar,.cp-param-matrix::-webkit-scrollbar{width:5px;height:5px;}
.cp-param-list::-webkit-scrollbar-track,.cp-param-matrix::-webkit-scrollbar-track{background:transparent;}
.cp-param-list::-webkit-scrollbar-thumb,.cp-param-matrix::-webkit-scrollbar-thumb{background:var(--line2);border-radius:4px;}
.cp-param-list::-webkit-scrollbar-thumb:hover,.cp-param-matrix::-webkit-scrollbar-thumb:hover{background:var(--ink3);}
.cp-foot{display:flex;align-items:center;gap:9px;margin-top:6px;}
.cp-kind{display:inline-flex;align-items:center;gap:4px;font-family:var(--font-mono);font-size:8.5px;letter-spacing:0.07em;text-transform:uppercase;color:var(--ink3);}
.cp-kind .ti{font-size:10px;color:var(--ink4);}
.cp-kind.red .ti{color:var(--red);}
.cp-kind.green .ti{color:var(--green);}
.cp-kind.amber .ti{color:var(--amber);}
.cp-kind.blue .ti{color:var(--blue);}
.cp-more{font-family:var(--font-mono);font-size:9px;letter-spacing:0.04em;color:var(--ink3);background:none;border:none;padding:0;cursor:pointer;transition:color 0.12s;}
.cp-more:hover{color:var(--accent);}

/* ── Operations ── */
.op-row{border-bottom:1px solid var(--line);}
.op-row:last-child{border-bottom:none;}
.op-item{display:grid;grid-template-columns:1fr auto auto;align-items:center;gap:8px;padding:9px 15px;transition:background 0.1s;cursor:pointer;}
.op-item:hover{background:var(--bg2);}
.op-caret{color:var(--ink3);}
.op-detail{padding:2px 15px 12px;background:var(--bg2);}
.op-progress{display:flex;align-items:center;gap:8px;margin:4px 0 9px;}
.op-progress-label{font-family:var(--font-mono);font-size:9px;color:var(--ink3);white-space:nowrap;}
.op-progress-bar{flex:1;height:3px;border-radius:3px;background:var(--line2);overflow:hidden;}
.op-progress-fill{height:100%;background:var(--green);border-radius:3px;transition:width 0.25s;}
.op-open{display:inline-flex;align-items:center;gap:5px;font-size:10px;color:var(--ink3);text-decoration:none;margin-top:10px;transition:color 0.12s;}
.op-open:hover{color:var(--accent);}
.op-open .ti{font-size:11px;}
.op-name{font-size:11.5px;color:var(--ink);display:flex;align-items:center;gap:7px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.op-name .ti{font-size:12px;color:var(--ink3);flex-shrink:0;}
.op-schedule{font-family:var(--font-mono);font-size:9px;color:var(--ink3);white-space:nowrap;}
.op-status{display:flex;align-items:center;gap:4px;font-family:var(--font-mono);font-size:9px;padding:2px 7px;border-radius:8px;white-space:nowrap;}
.op-status.ran{background:var(--blue-bg);color:var(--blue);}
.op-status.scheduled{background:var(--bg3);color:var(--ink3);}
.op-status.running{background:var(--green-dim);color:var(--green);}

/* ── Actions ── */
.action-item{padding:11px 15px;border-bottom:1px solid var(--line);}
.action-item:last-child{border-bottom:none;}
.action-header{display:flex;align-items:flex-start;gap:9px;margin-bottom:7px;}
.action-bar{width:3px;border-radius:2px;flex-shrink:0;align-self:stretch;min-height:16px;}
.action-bar.amber{background:var(--amber);}
.action-bar.red{background:var(--red);}
.action-title{font-size:11.5px;font-weight:600;color:var(--ink);margin-bottom:2px;letter-spacing:-0.01em;}
.action-desc{font-size:11px;color:var(--ink2);line-height:1.5;}
.action-source{font-family:var(--font-mono);font-size:8.5px;color:var(--ink3);letter-spacing:0.06em;text-transform:uppercase;margin-top:3px;}
.action-btns{display:flex;gap:5px;padding-left:12px;}
.btn{padding:4px 11px;border-radius:var(--radius);font-size:11px;font-family:var(--font-body);cursor:pointer;transition:all 0.1s;border:1px solid var(--line2);background:transparent;color:var(--ink2);}
.btn:hover{background:var(--bg2);color:var(--ink);}
.btn.approve{background:rgba(var(--c-pos-rgb),0.10);border-color:rgba(var(--c-pos-rgb),0.20);color:rgba(var(--c-pos-rgb),0.90);font-weight:500;}
.btn.approve:hover{background:rgba(var(--c-pos-rgb),0.16);}
.btn.reject{background:rgba(var(--c-neg-rgb),0.07);border-color:rgba(var(--c-neg-rgb),0.15);color:rgba(var(--c-neg-rgb),0.70);}
.btn.reject:hover{background:rgba(var(--c-neg-rgb),0.12);}

/* ── Model rows (inside panel) ── */
.model-row{display:flex;align-items:center;gap:8px;padding:10px 15px;border-bottom:1px solid var(--line);transition:background 0.1s;cursor:pointer;}
.model-row:last-child{border-bottom:none;}
.model-row:hover{background:var(--bg2);}
.model-row-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;}
.model-row-name{font-size:11.5px;font-weight:500;color:var(--ink);display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.model-row-meta{display:flex;align-items:center;gap:8px;font-family:var(--font-mono);font-size:9px;color:var(--ink3);}
.model-row-expand{width:18px;height:18px;display:flex;align-items:center;justify-content:center;border-radius:4px;border:1px solid var(--line2);background:transparent;color:var(--ink3);cursor:pointer;flex-shrink:0;transition:all 0.12s;font-size:10px;}
.model-row-expand:hover{background:var(--bg3);color:var(--ink);}
.model-row-expand.open{background:rgba(var(--accent-rgb),0.10);border-color:rgba(var(--accent-rgb),0.25);color:var(--accent);}
.model-params-preview{padding:10px 15px 12px;background:var(--bg2);border-bottom:1px solid var(--line);display:grid;grid-template-columns:1fr 1fr;gap:5px;}
.model-param-cell{display:flex;align-items:center;justify-content:space-between;padding:4px 8px;background:var(--bg1);border:1px solid var(--line);border-radius:var(--radius);}
.model-param-name{font-family:var(--font-mono);font-size:9px;color:var(--ink3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:70px;}
.model-param-val{font-family:var(--font-mono);font-size:10px;font-weight:500;color:var(--ink);flex-shrink:0;}
.model-params-empty{font-family:var(--font-mono);font-size:9px;color:var(--ink4);text-align:center;padding:8px 0;}

/* ── Model cards ── */
.model-card{background:var(--bg1);border:1px solid var(--line);border-radius:var(--radius2);padding:13px 15px;display:flex;flex-direction:column;gap:9px;box-shadow:var(--shadow-xs);transition:box-shadow 0.15s,border-color 0.15s;cursor:pointer;text-decoration:none;}
.model-card:hover{box-shadow:var(--shadow-sm);border-color:var(--line2);}
.model-card.live{border-color:rgba(22,163,74,0.22);box-shadow:0 0 0 1px rgba(22,163,74,0.08),var(--shadow-xs);}
.model-card-header{display:flex;align-items:center;justify-content:space-between;}
.model-card-name{font-size:11.5px;font-weight:600;color:var(--ink);display:flex;align-items:center;gap:6px;letter-spacing:-0.01em;flex-wrap:wrap;}
.model-tag{font-family:var(--font-mono);font-size:8.5px;letter-spacing:0.08em;text-transform:uppercase;padding:1.5px 6px;border-radius:3px;background:var(--bg3);color:var(--ink3);}
.model-tag.prod{background:var(--amber-bg);color:var(--amber);}
.model-tag.live{background:var(--green-dim);color:var(--green);}
.model-signals{display:grid;grid-template-columns:1fr 1fr;gap:5px;}
.signal-row{display:flex;align-items:center;justify-content:space-between;padding:4px 7px;background:var(--bg2);border-radius:var(--radius);border:1px solid var(--line);}
.signal-name{font-family:var(--font-mono);font-size:9px;color:var(--ink3);}
.signal-val{font-family:var(--font-mono);font-size:10.5px;font-weight:500;}
.signal-val.green{color:var(--green);}
.signal-val.amber{color:var(--amber);}
.signal-val.red{color:var(--red);}
.model-bar{height:2px;background:var(--bg3);border-radius:1px;overflow:hidden;}
.model-bar-fill{height:100%;border-radius:1px;background:var(--green);transition:width 0.4s ease;}
.model-bar-fill.amber{background:var(--amber);}
.model-bar-fill.red{background:var(--red);}
.model-footer{display:flex;align-items:center;justify-content:space-between;}
.model-last{font-family:var(--font-mono);font-size:9px;color:var(--ink3);}
.model-dims{font-family:var(--font-mono);font-size:9px;color:var(--ink3);padding:1.5px 6px;background:var(--bg3);border-radius:3px;}

/* ── Misc ── */
.section-label{font-family:var(--font-mono);font-size:8.5px;letter-spacing:0.14em;text-transform:uppercase;color:var(--ink3);}
.pending-badge{font-family:var(--font-mono);font-size:9px;background:var(--amber-bg);border:1px solid rgba(180,83,9,0.22);color:var(--amber);padding:2px 7px;border-radius:4px;}
.hermes-strip{display:flex;align-items:center;gap:8px;padding:7px 12px;background:var(--bg2);border:1px solid var(--line);border-radius:var(--radius);font-size:11px;color:var(--ink2);}
.hermes-name{font-family:var(--font-mono);font-size:9.5px;font-weight:500;color:var(--ink);}
.hermes-info{font-size:11px;color:var(--ink2);}
.empty-state{padding:20px 15px;font-family:var(--font-mono);font-size:10px;color:var(--ink4);text-align:center;}
.skeleton-row{height:9px;border-radius:5px;margin:9px 12px;background:var(--ink4);animation:skeleton-pulse 1.3s ease-in-out infinite;}
@keyframes skeleton-pulse{0%,100%{opacity:0.10;}50%{opacity:0.22;}}

/* ── Chat bar ── */
.chat-bar{background:var(--bg1);border:1.5px solid var(--line2);border-radius:10px;padding:10px 13px;display:flex;align-items:center;gap:9px;box-shadow:var(--shadow-xs);transition:border-color 0.15s,box-shadow 0.15s;}
.chat-bar:focus-within{border-color:var(--line3);box-shadow:var(--shadow-sm);}
.chat-input{flex:1;background:transparent;border:none;outline:none;color:var(--ink);font-family:var(--font-body);font-size:13px;}
.chat-input::placeholder{color:var(--ink4);}
.chat-send{width:27px;height:27px;background:var(--ink);border:none;border-radius:6px;display:flex;align-items:center;justify-content:center;cursor:pointer;color:var(--bg1);flex-shrink:0;transition:background 0.12s;}
.chat-send:hover{background:#2D2A25;}

/* ── Animations ── */
@keyframes fadeUp{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:translateY(0);}}
@keyframes spin{from{transform:rotate(0deg);}to{transform:rotate(360deg);}}
.stat-card{animation:fadeUp 0.4s ease both;}
.stat-card:nth-child(1){animation-delay:0.05s;}
.stat-card:nth-child(2){animation-delay:0.10s;}
.stat-card:nth-child(3){animation-delay:0.15s;}
.stat-card:nth-child(4){animation-delay:0.20s;}
.stat-card:nth-child(5){animation-delay:0.25s;}
.macro-strip{animation:fadeUp 0.4s 0.28s ease both;}
.three-col{animation:fadeUp 0.4s 0.36s ease both;}
.chat-bar{animation:fadeUp 0.4s 0.44s ease both;}

/* ═══════════════════════════════════════════════════════
   TABLET  640px – 1023px
   Sidebar collapses to icon-only (56px).
   Stat strip → 3 cols. Three-col → 2 cols.
   Model cards go full-width below.
═══════════════════════════════════════════════════════ */
@media (min-width: 640px) and (max-width: 1023px) {
  :root { --sidebar-w: 56px; }

  .sidebar { width: 56px; }
  .sidebar-logo { padding: 14px 0; justify-content: center; }
  .logo-text { opacity: 0; pointer-events: none; width: 0; overflow: hidden; }
  .sidebar-section { padding: 14px 6px 4px; }
  .sidebar-label { display: none; }
  .nav-item { justify-content: center; padding: 8px 6px; gap: 0; }
  .nav-text { display: none; }
  .nav-badge { display: none; }
  .sidebar-bottom { display: none; }

  /* Topbar */
  .topbar { padding: 0 18px; gap: 8px; }
  .topbar-sub { display: none; }
  .topbar-sync { display: none; }

  /* Stat strip 3-col */
  .stat-strip { grid-template-columns: repeat(3, 1fr); }

  /* Three-col → 2-col + model cards span full width */
  .three-col { grid-template-columns: 1fr 1fr; }
  .model-cards-col {
    grid-column: 1 / -1;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: stretch;
  }
  .model-cards-col .section-label { flex: 0 0 100%; }
  .model-card { flex: 1 1 calc(50% - 4px); min-width: 220px; }

  /* Content spacing */
  .content { padding: 18px 18px 40px; }
}

/* ═══════════════════════════════════════════════════════
   MOBILE  < 640px
   Sidebar off-screen, hamburger toggle, overlay.
   Single column layout throughout.
═══════════════════════════════════════════════════════ */
@media (max-width: 639px) {
  /* Layout full width */
  .layout { grid-template-columns: 1fr; }

  /* Sidebar overlays content on mobile (no margin push) */
  .sidebar { width: 216px; }
  .sidebar-hidden .main { margin-left: 0; }
  .layout:not(.sidebar-hidden) .main { margin-left: 0; }
  .layout:not(.sidebar-hidden) .sidebar-overlay { display: block; }

  /* Topbar */
  .topbar { padding: 0 14px; gap: 8px; height: 48px; }
  .topbar-slash { display: none; }
  .topbar-sub { display: none; }
  .topbar-sync { display: none; }
  .hermes-badge { display: none; }
  .topbar-export { display: none; }
  .topbar-title { font-size: 15px; }

  /* Content */
  .content { padding: 14px 14px 60px; gap: 12px; }

  /* Stat strip 2-col */
  .stat-strip { grid-template-columns: repeat(2, 1fr); gap: 8px; }
  .stat-value { font-size: 20px; }

  /* Macro header — hide regime badge on very small screens */
  .macro-header { flex-wrap: wrap; gap: 6px; }
  .macro-title { font-size: 8px; }

  /* Three-col → single column, hide checkpoints panel */
  .three-col { grid-template-columns: 1fr; gap: 10px; }
  .checkpoint-col-desktop { display: none; }
  .checkpoint-mobile-btn { display: flex; }
  .checkpoint-modal-backdrop { display: flex; }

  /* Hermes strip — hide long text on small screens */
  .hermes-info { display: none; }

  /* Chat bar placeholder shorter */
  .chat-input::placeholder { font-size: 12px; }

  /* Model rows, op rows, action items — tighter on mobile */
  .model-row { padding: 8px 10px; gap: 6px; }
  .model-row-name { white-space: normal; word-break: break-word; }
  .model-row-expand { flex-shrink: 0; }
  .op-item { padding: 7px 10px; gap: 6px; grid-template-columns: minmax(0,1fr) auto; }
  .op-schedule { display: none; }
  .op-status { font-size: 8px; padding: 2px 5px; flex-shrink: 0; }
  .action-item { padding: 8px 10px; }
  .action-btns { padding-left: 8px; }
}

/* ═══════════════════════════════════════════════════════
   SMALL MOBILE  < 400px
   Extra tweaks for very small screens.
═══════════════════════════════════════════════════════ */
@media (max-width: 399px) {
  .stat-strip { grid-template-columns: repeat(2, 1fr); }
  .topbar-btn:not(.primary) { display: none; }
  .regime-badge { display: none; }

  /* Even tighter on < 400px */
  .model-row { padding: 7px 8px; gap: 5px; }
  .op-item { padding: 6px 8px; gap: 5px; }
  .action-item { padding: 7px 8px; }
  .action-btns { padding-left: 6px; gap: 4px; }
  .model-row-expand { width: 16px; height: 16px; flex-shrink: 0; }
}
      `}</style>

      <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@latest/tabler-icons.min.css" />

      {/* Mobile overlay */}
      {sidebarOpen && (
        <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} />
      )}

      <div className={`layout os-page${sidebarOpen ? '' : ' sidebar-hidden'}`}>
        {showGraphBg && (
          <div className="os-graph-bg" aria-hidden>
            <CausalField className="h-full w-full" />
            <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(ellipse 95% 75% at 50% 32%, transparent, color-mix(in srgb, var(--bg) 55%, transparent) 96%)' }} />
          </div>
        )}

        {/* ── SIDEBAR ── */}
        <aside className="sidebar">
          <div className="sidebar-logo">
            <Link href="/os" style={{ textDecoration: 'none' }}>
              <span style={{ fontSize: 15, fontWeight: 600, letterSpacing: '-0.01em', color: 'var(--ink)' }}>
                <span style={{ color: 'var(--accent)', display: 'inline-flex', alignItems: 'center' }}>
                  <ScillionMark variant="crest" size={15} strokeWidth={1.4} />
                </span>scillion
              </span>
            </Link>
            <button
              className="hamburger-btn"
              aria-label="Close menu"
              onClick={() => setSidebarOpen(false)}
              style={{ width: 28, height: 28 }}
            >
              <i className="ti ti-menu-2" style={{ fontSize: '14px' }} aria-hidden="true"></i>
            </button>
          </div>

          <div className="sidebar-section">
            <nav className="sidebar-nav">
              <button className="nav-item" style={{ background: 'none', width: '100%', textAlign: 'left' }} onClick={() => setModelsExpanded(v => !v)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
                  <line x1="12" y1="12" x2="4" y2="5"/><line x1="12" y1="12" x2="20" y2="5"/>
                  <line x1="12" y1="12" x2="21" y2="13"/><line x1="12" y1="12" x2="6" y2="20"/>
                  <line x1="4" y1="5" x2="20" y2="5"/><line x1="20" y1="5" x2="21" y2="13"/>
                  <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>
                  <circle cx="4" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                  <circle cx="20" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                  <circle cx="21" cy="13" r="1.8" fill="currentColor" stroke="none"/>
                  <circle cx="6" cy="20" r="1.8" fill="currentColor" stroke="none"/>
                </svg>
                <span className="nav-text">Models</span>
                {states.length > 0 && <span className="nav-badge" style={{ background: 'var(--bg3)', color: 'var(--ink3)' }}>{states.length}</span>}
                <i className={`ti ti-chevron-right nav-chevron${modelsExpanded ? ' open' : ''}`} aria-hidden="true"></i>
              </button>
              {modelsExpanded && (
                <div className="nav-sub">
                  <button className="nav-sub-item" style={{ background: 'none', border: 'none', cursor: 'pointer', width: '100%', textAlign: 'left' }}
                          onClick={() => { setSidebarOpen(false); setCreatingState(true) }}>
                    <i className="ti ti-plus" aria-hidden="true"></i>
                    <span>New model</span>
                  </button>
                  <Link href="/dashboard" className="nav-sub-item" onClick={() => setSidebarOpen(false)}>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
                      <line x1="12" y1="12" x2="4" y2="5"/><line x1="12" y1="12" x2="20" y2="5"/>
                      <line x1="12" y1="12" x2="21" y2="13"/><line x1="12" y1="12" x2="6" y2="20"/>
                      <line x1="4" y1="5" x2="20" y2="5"/><line x1="20" y1="5" x2="21" y2="13"/>
                      <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>
                      <circle cx="4" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                      <circle cx="20" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                      <circle cx="21" cy="13" r="1.8" fill="currentColor" stroke="none"/>
                      <circle cx="6" cy="20" r="1.8" fill="currentColor" stroke="none"/>
                    </svg>
                    <span>All models</span>
                  </Link>
                  {states.slice(0, 6).map(state => (
                    <Link key={state.id} href={`/dashboard/${state.id}`} className="nav-sub-item" onClick={() => setSidebarOpen(false)}>
                      <i className="ti ti-circle-dot" aria-hidden="true"></i>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{state.name.length > 18 ? state.name.slice(0, 18) + '…' : state.name}</span>
                    </Link>
                  ))}
                </div>
              )}
              <button className="nav-item" style={{ background: 'none', width: '100%', textAlign: 'left' }} onClick={() => setOpsExpanded(v => !v)}>
                <Network size={14} strokeWidth={1.8} style={{ flexShrink: 0 }} aria-hidden="true" />
                <span className="nav-text">Operations</span>
                {runningOperationsCount > 0 && <span className="nav-badge green">{runningOperationsCount}</span>}
                <i className={`ti ti-chevron-right nav-chevron${opsExpanded ? ' open' : ''}`} aria-hidden="true"></i>
              </button>
              {opsExpanded && (
                <div className="nav-sub">
                  <button className="nav-sub-item" style={{ background: 'none', border: 'none', cursor: 'pointer', width: '100%', textAlign: 'left' }}
                          onClick={() => { setSidebarOpen(false); setCreatingOperation(true) }}>
                    <i className="ti ti-plus" aria-hidden="true"></i>
                    <span>New operation</span>
                  </button>
                  <Link href="/dashboard/operations" className="nav-sub-item" onClick={() => setSidebarOpen(false)}>
                    <Network size={11} strokeWidth={1.8} style={{ flexShrink: 0 }} aria-hidden="true" />
                    <span>All operations</span>
                  </Link>
                  {operations.map(op => (
                    <Link key={op.id} href={`/dashboard/operations/${op.id}`} className="nav-sub-item" onClick={() => setSidebarOpen(false)}>
                      <Network size={11} strokeWidth={1.8} style={{ flexShrink: 0 }} aria-hidden="true" />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{op.name ?? `Run #${op.id}`}</span>
                    </Link>
                  ))}
                </div>
              )}
              <button className="nav-item" style={{ background: 'none', width: '100%', textAlign: 'left' }} onClick={() => setActionsExpanded(v => !v)}>
                <i className="ti ti-bolt" aria-hidden="true"></i>
                <span className="nav-text">Actions</span>
                {pendingActions.length > 0 && <span className="nav-badge amber">{pendingActions.length}</span>}
                <i className={`ti ti-chevron-right nav-chevron${actionsExpanded ? ' open' : ''}`} aria-hidden="true"></i>
              </button>
              {actionsExpanded && (
                <div className="nav-sub">
                  <button className="nav-sub-item" style={{ background: 'none', border: 'none', cursor: 'pointer', width: '100%', textAlign: 'left' }}
                          onClick={() => { setSidebarOpen(false); setCreatingActionForOperationId(operations[0]?.id ?? null) }}>
                    <i className="ti ti-plus" aria-hidden="true"></i>
                    <span>New action</span>
                  </button>
                  <Link href="/dashboard/operations" className="nav-sub-item" onClick={() => setSidebarOpen(false)}>
                    <i className="ti ti-bolt" aria-hidden="true"></i>
                    <span>All actions</span>
                  </Link>
                  {allActions.map(action => (
                    <Link key={action.id} href={`/dashboard/operations/${action.operation_id}`} className="nav-sub-item" onClick={() => setSidebarOpen(false)}>
                      <i className="ti ti-bolt" aria-hidden="true"></i>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{action.name}</span>
                    </Link>
                  ))}
                </div>
              )}
            </nav>
          </div>

        </aside>

        {/* ── MAIN ── */}
        <main className="main">

          {/* TOPBAR */}
          <header className="topbar">
            {!sidebarOpen && (
              <button
                className="hamburger-btn"
                aria-label="Open menu"
                onClick={() => setSidebarOpen(true)}
              >
                <i className="ti ti-menu-2" style={{ fontSize: '15px' }} aria-hidden="true"></i>
              </button>
            )}

            <span className="topbar-title" {...spotlight.holdHandlers}>Master panel</span>
            <span className="topbar-slash">/</span>
            <span className="topbar-sub">
              {new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
            </span>

            <div className="topbar-spacer"></div>

            <button
              className="checkpoint-mobile-btn"
              onClick={() => setBlueprintsOpen(true)}
              title="Blueprints"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ink3)', padding: '5px 4px' }}
            >
              <LayoutTemplate size={14} strokeWidth={1.8} aria-hidden="true" />
            </button>

            <button
              className="checkpoint-mobile-btn"
              onClick={() => setCheckpointsModalOpen(true)}
              title="Checkpoints"
              style={{ alignItems: 'center', justifyContent: 'center', background: 'none', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '5px 7px', color: 'var(--ink2)', cursor: 'pointer' }}
            >
              <Clock size={14} strokeWidth={1.8} aria-hidden="true" />
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <Link
                href="/usage"
                style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--ink3)', textDecoration: 'none', letterSpacing: '0.04em' }}
                onMouseEnter={e => { (e.currentTarget as HTMLAnchorElement).style.color = 'var(--ink)' }}
                onMouseLeave={e => { (e.currentTarget as HTMLAnchorElement).style.color = 'var(--ink3)' }}
              >
                Guide
              </Link>
              <button
                type="button"
                role="switch"
                aria-checked={showGraphBg}
                onClick={toggleGraphBg}
                title={showGraphBg ? 'Hide graph background' : 'Show graph background'}
                style={{
                  position: 'relative', flexShrink: 0, width: 34, height: 18, padding: 0,
                  borderRadius: 999, border: 'none', cursor: 'pointer',
                  background: showGraphBg ? 'var(--accent)' : 'var(--bg3)',
                  transition: 'background 0.2s',
                }}
              >
                <span style={{
                  position: 'absolute', top: 2, left: 2, width: 14, height: 14, borderRadius: '50%',
                  background: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
                  transform: showGraphBg ? 'translateX(16px)' : 'translateX(0)',
                  transition: 'transform 0.2s',
                }} />
              </button>
              <ThemeToggle />
              <button
                title="Log out"
                onClick={() => { clearAccessToken(); router.push('/') }}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ink3)', padding: 0 }}
                onMouseEnter={e => { e.currentTarget.style.color = 'var(--ink)' }}
                onMouseLeave={e => { e.currentTarget.style.color = 'var(--ink3)' }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
                  <polyline points="16 17 21 12 16 7"/>
                  <line x1="21" y1="12" x2="9" y2="12"/>
                </svg>
              </button>
            </div>

          </header>

          <div className="content">

            {/* STAT STRIP */}
            <div className="stat-strip">
              <Link href="/dashboard" className="stat-card" style={{ textDecoration: 'none' }}>
                <div className="stat-header">
                  <span className="stat-label">Models</span>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="stat-icon" aria-hidden="true">
                    <line x1="12" y1="12" x2="4" y2="5"/><line x1="12" y1="12" x2="20" y2="5"/>
                    <line x1="12" y1="12" x2="21" y2="13"/><line x1="12" y1="12" x2="6" y2="20"/>
                    <line x1="4" y1="5" x2="20" y2="5"/><line x1="20" y1="5" x2="21" y2="13"/>
                    <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>
                    <circle cx="4" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                    <circle cx="20" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                    <circle cx="21" cy="13" r="1.8" fill="currentColor" stroke="none"/>
                    <circle cx="6" cy="20" r="1.8" fill="currentColor" stroke="none"/>
                  </svg>
                </div>
                <div className={`stat-value ${states.length > 0 ? 'green' : ''}`}>{states.length}</div>
              </Link>
              <Link href="/dashboard/operations" className="stat-card" style={{ textDecoration: 'none' }}>
                <div className="stat-header">
                  <span className="stat-label">Operations</span>
                  <Network size={13} strokeWidth={1.8} className="stat-icon" aria-hidden="true" />
                </div>
                <div className="stat-value">{operations.length}</div>
              </Link>
              <Link href="/dashboard/operations" className="stat-card" style={{ textDecoration: 'none' }}>
                <div className="stat-header">
                  <span className="stat-label">Actions</span>
                  <i className="ti ti-bolt stat-icon" aria-hidden="true"></i>
                </div>
                <div className={`stat-value ${pendingActions.length > 0 ? 'amber' : 'green'}`}>{pendingActions.length}</div>
                <div className="stat-delta" style={{ color: pendingActions.length > 0 ? 'var(--amber)' : undefined }}>
                  {pendingActions.length > 0 ? 'Need approval' : ''}
                </div>
              </Link>
              <div className="stat-card">
                <div className="stat-header">
                  <span className="stat-label">Recent checkpoints (events) </span>
                  <Clock size={13} strokeWidth={1.8} className="stat-icon" aria-hidden="true" />
                </div>
                <div className="stat-value">{checkpoints24h.length}</div>
              </div>
            </div>

            {/* SPOTLIGHT — pinned parameters at a glance (hidden reveal; 3s press on "Master panel") */}
            {spotlight.revealed && (
              <div style={{ marginTop: 14 }}>
                <SpotlightWidget states={states} />
              </div>
            )}

            {/* MASTER MODEL GRAPH — the canonical structure view, computed server-side (attach_graph) */}
            <div style={{ marginTop: 14 }}>
              <MasterModelGraph states={states} />
            </div>

            {/* THREE COL */}
            <div className="three-col">

              {/* CHECKPOINTS — left, widest column (hidden on mobile, shown via modal) */}
              <div className="checkpoint-col-desktop panel-wrap">
                <button className="agent-chip" onClick={() => askSection('Summarise my recent checkpoints and highlight anything that needs attention.')} title="Ask agent"><ScillionMark variant="crest" size={13} strokeWidth={1.5} /></button>
                <div className="panel">
                <div className="panel-header">
                  <Link href="/dashboard" className="panel-title">
                    <Clock size={13} strokeWidth={1.8} style={{ flexShrink: 0 }} aria-hidden="true" />
                    Checkpoints
                  </Link>
                  <select
                    value={checkpointDateFilter}
                    onChange={e => setCheckpointDateFilter(e.target.value as typeof checkpointDateFilter)}
                    style={{ fontFamily: 'var(--font-mono)', fontSize: 9.5, color: 'var(--ink3)', background: 'var(--bg2)', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '2px 6px', cursor: 'pointer', outline: 'none' }}
                  >
                    <option value="today">Today</option>
                    <option value="7d">Last 7 days</option>
                    <option value="30d">Last 30 days</option>
                    <option value="all">All time</option>
                  </select>
                </div>
                <div style={{ display: 'flex', gap: 6, padding: '6px 12px 4px' }}>
                  <input
                    type="text"
                    value={checkpointSearch}
                    onChange={e => setCheckpointSearch(e.target.value)}
                    placeholder="Search checkpoints…"
                    style={{ flex: 1, minWidth: 0, fontSize: 10, color: 'var(--ink)', background: 'var(--bg2)', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '3px 8px', outline: 'none' }}
                  />
                  <select
                    value={checkpointModelFilter}
                    onChange={e => setCheckpointModelFilter(e.target.value)}
                    style={{ fontFamily: 'var(--font-mono)', fontSize: 9.5, color: 'var(--ink3)', background: 'var(--bg2)', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '2px 6px', cursor: 'pointer', outline: 'none', maxWidth: 130 }}
                  >
                    <option value="all">All models</option>
                    {checkpointModels.map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
                <div style={{ overflowY: 'auto', maxHeight: 340 }}>
                  {!loaded ? <Skeleton rows={5} /> : filteredCheckpoints.length === 0 ? (
                    <div className="empty-state">No checkpoints yet{checkpointDateFilter !== 'all' ? ' in this period' : ' yet'}</div>
                  ) : filteredCheckpoints.map(checkpoint => (
                    <CheckpointCard
                      key={checkpoint.id}
                      checkpoint={checkpoint}
                      expanded={expandedCheckpoints.has(checkpoint.id)}
                      onToggleExpand={() => toggleCheckpointExpand(checkpoint.id)}
                      onNavigate={() => setSidebarOpen(false)}
                    />
                  ))}
                </div>
              </div>
              </div>

              {/* OPERATIONS + ACTIONS — middle column */}
              <div className="ops-col">

                <div className="panel-wrap">
                  <button className="agent-chip" onClick={() => askSection('Give me a status overview of my recent operations and flag any issues.')} title="Ask agent"><ScillionMark variant="crest" size={13} strokeWidth={1.5} /></button>
                  <div className="panel">
                  <div className="panel-header">
                    <Link href="/dashboard/operations" className="panel-title">
                      <Network size={13} strokeWidth={1.8} style={{ flexShrink: 0 }} aria-hidden="true" />
                      Operations
                    </Link>
                  </div>
                  <div style={{ overflowY: 'auto', maxHeight: 360 }}>
                    {!loaded ? <Skeleton rows={3} /> : operations.length === 0 ? (
                      <>
                        <div className="empty-state">No operations yet</div>
                        <div style={{ padding: '0 6px 12px' }}>
                          <button className="nav-sub-item" style={{ background: 'none', border: 'none', cursor: 'pointer', width: '100%', textAlign: 'left' }}
                                  onClick={() => setCreatingOperation(true)}>
                            <i className="ti ti-plus" aria-hidden="true"></i>
                            <span>New operation</span>
                          </button>
                        </div>
                      </>
                    ) : operations.map(operation => (
                      <OperationRow key={operation.id} operation={operation} />
                    ))}
                  </div>
                </div>
                </div>

                <div className="panel-wrap">
                  <button className="agent-chip" onClick={() => askSection('Explain my actions and help me decide which to approve or reject.')} title="Ask agent"><ScillionMark variant="crest" size={13} strokeWidth={1.5} /></button>
                  <div className="panel">
                  <div className="panel-header">
                    <Link href="/dashboard/operations" className="panel-title">
                      <i className="ti ti-bolt" aria-hidden="true"></i>
                      Actions
                    </Link>
                    {pendingActions.length > 0 && (
                      <span className="pending-badge">{pendingActions.length} pending</span>
                    )}
                  </div>
                  <div style={{ overflowY: 'auto', maxHeight: 160 }}>
                    {!loaded ? <Skeleton rows={3} /> : pendingActions.length === 0 ? (
                      <>
                        <div className="empty-state">No actions yet</div>
                        <div style={{ padding: '0 6px 12px' }}>
                          <button className="nav-sub-item" style={{ background: 'none', border: 'none', cursor: 'pointer', width: '100%', textAlign: 'left' }}
                                  onClick={() => setCreatingActionForOperationId(operations[0]?.id ?? null)}>
                            <i className="ti ti-plus" aria-hidden="true"></i>
                            <span>New action</span>
                          </button>
                        </div>
                      </>
                    ) : pendingActions.map(action => (
                      <div key={action.id} className="action-item">
                        <div className="action-header">
                          <div className="action-bar amber"></div>
                          <div style={{ flex: 1 }}>
                            <div className="action-title">{action.name}</div>
                            {action.description && (
                              <div className="action-desc">{action.description}</div>
                            )}
                            {action.trigger_note && (
                              <div className="action-desc">{action.trigger_note}</div>
                            )}
                            <div className="action-source">proposed {relativeTime(action.created_at)}</div>
                          </div>
                        </div>
                        <div className="action-btns">
                          <button className="btn approve" onClick={() => handleApprove(action.id)}>Approve</button>
                          <button className="btn reject" onClick={() => handleReject(action.id)}>Reject</button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                </div>
              </div>

              {/* MODELS — right column */}
              <div className="panel-wrap">
                <button className="agent-chip" onClick={() => askSection('Give me an overview of my models, their state, and what I should focus on next.')} title="Ask agent"><ScillionMark variant="crest" size={13} strokeWidth={1.5} /></button>
                <div className="panel">
                  <div className="panel-header">
                    <Link href="/dashboard" className="panel-title">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
                        <line x1="12" y1="12" x2="4" y2="5"/><line x1="12" y1="12" x2="20" y2="5"/>
                        <line x1="12" y1="12" x2="21" y2="13"/><line x1="12" y1="12" x2="6" y2="20"/>
                        <line x1="4" y1="5" x2="20" y2="5"/><line x1="20" y1="5" x2="21" y2="13"/>
                        <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>
                        <circle cx="4" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                        <circle cx="20" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                        <circle cx="21" cy="13" r="1.8" fill="currentColor" stroke="none"/>
                        <circle cx="6" cy="20" r="1.8" fill="currentColor" stroke="none"/>
                      </svg>
                      Models
                    </Link>
                  </div>
                  <div style={{ overflowY: 'auto', maxHeight: 340 }}>
                    {!loaded ? <Skeleton rows={5} /> : states.length === 0 ? (
                      <>
                        <div className="empty-state">No models yet</div>
                        <div style={{ padding: '0 6px 12px' }}>
                          <button className="nav-sub-item" style={{ background: 'none', border: 'none', cursor: 'pointer', width: '100%', textAlign: 'left' }}
                                  onClick={() => setCreatingState(true)}>
                            <i className="ti ti-plus" aria-hidden="true"></i>
                            <span>New model</span>
                          </button>
                        </div>
                      </>
                    ) : states.map(state => {
                      const isFeatured = state.id === featuredState?.id
                      const isExpanded = expandedModelId === state.id
                      const isLoading = loadingModelId === state.id
                      const allScalarParams = (modelParamsCache[state.id] ?? []).filter(p => typeof p.value === 'number')
                      const openParamGroup = expandedParamGroup[state.id] ?? null
                      return (
                        <div key={state.id}>
                          <div className="model-row">
                            <i className="ti ti-circle-dot" style={{ color: isFeatured ? 'var(--green)' : 'var(--ink4)', fontSize: 11, flexShrink: 0 }} aria-hidden="true"></i>
                            <Link href={`/dashboard/${state.id}`} className="model-row-body" style={{ textDecoration: 'none' }}>
                              <div className="model-row-name">
                                {state.name}
                              </div>
                              <div className="model-row-meta">
                                <span>opened {relativeTime(state.last_opened_at ?? state.created_at)}</span>
                              </div>
                            </Link>
                            <button
                              className={`model-row-expand${isExpanded ? ' open' : ''}`}
                              onClick={e => { e.stopPropagation(); void toggleModelExpand(state.id) }}
                              title="Preview parameters"
                            >
                              {isLoading
                                ? <i className="ti ti-loader-2" style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true"></i>
                                : <i className={`ti ti-chevron-${isExpanded ? 'up' : 'down'}`} aria-hidden="true"></i>
                              }
                            </button>
                          </div>
                          {isExpanded && (
                            <div className="model-params-preview" style={{ display: 'block', padding: '10px 15px 12px' }}>
                              {isLoading ? (
                                <div className="model-params-empty">Loading…</div>
                              ) : (
                                <>
                                  {/* Actions row: quick-nav left, edit/delete right */}
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                      <Link
                                        href={`/dashboard/${state.id}`}
                                        title="Model graph"
                                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(var(--fg-rgb),0.05)', border: '1px solid rgba(var(--fg-rgb),0.1)', color: 'rgba(var(--fg-rgb),0.6)', borderRadius: 'var(--radius)', padding: '4px 7px', textDecoration: 'none' }}
                                        onClick={e => e.stopPropagation()}
                                      >
                                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                          <circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>
                                          <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
                                        </svg>
                                      </Link>
                                      <Link
                                        href={`/dashboard/${state.id}/playground`}
                                        title="Playground"
                                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(var(--c-teal-rgb),0.10)', border: '1px solid rgba(var(--c-teal-rgb),0.45)', color: 'rgba(var(--c-teal-rgb),0.95)', borderRadius: 'var(--radius)', padding: '4px 7px', textDecoration: 'none' }}
                                        onClick={e => e.stopPropagation()}
                                      >
                                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                          <path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/>
                                        </svg>
                                      </Link>
                                      <Link
                                        href={`/dashboard/${state.id}/calibration`}
                                        title="Calibration"
                                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(var(--c-amber-rgb),0.10)', border: '1px solid rgba(var(--c-amber-rgb),0.40)', color: 'rgba(var(--c-amber-rgb),0.95)', borderRadius: 'var(--radius)', padding: '4px 7px', textDecoration: 'none' }}
                                        onClick={e => e.stopPropagation()}
                                      >
                                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                          <circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>
                                          <line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/>
                                          <line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/>
                                        </svg>
                                      </Link>
                                    </div>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                      <button
                                        title="Duplicate model"
                                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ink2)', background: 'var(--bg1)', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '4px 7px', cursor: 'pointer' }}
                                        onClick={async e => {
                                          e.stopPropagation()
                                          const token = getAccessToken() ?? ''
                                          await duplicateState({ headers: { Authorization: `Bearer ${token}` }, path: { state_id: state.id } })
                                          void fetchAll()
                                        }}
                                      >
                                        <i className="ti ti-copy" style={{ fontSize: 11 }} aria-hidden="true"></i>
                                      </button>
                                      <button
                                        title="Edit model"
                                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ink2)', background: 'var(--bg1)', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '4px 7px', cursor: 'pointer' }}
                                        onClick={e => { e.stopPropagation(); setEditingState(state) }}
                                      >
                                        <i className="ti ti-pencil" style={{ fontSize: 11 }} aria-hidden="true"></i>
                                      </button>
                                      <button
                                        title="Delete model"
                                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--red)', background: 'var(--bg1)', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '4px 7px', cursor: 'pointer' }}
                                        onClick={e => { e.stopPropagation(); setDeletingState(state) }}
                                      >
                                        <i className="ti ti-trash" style={{ fontSize: 11 }} aria-hidden="true"></i>
                                      </button>
                                    </div>
                                  </div>

                                  {/* Param count brief */}
                                  {allScalarParams.length === 0 ? (
                                    <div className="model-params-empty">No scalar parameters</div>
                                  ) : (
                                    <>
                                      <button
                                        style={{ display: 'flex', alignItems: 'center', gap: 4, fontFamily: 'var(--font-mono)', fontSize: 9, color: 'var(--ink2)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 0', width: '100%' }}
                                        onClick={e => {
                                          e.stopPropagation()
                                          setExpandedParamGroup(prev => ({ ...prev, [state.id]: prev[state.id] ? null : 'parameters' }))
                                        }}
                                      >
                                        <i className={`ti ti-chevron-${openParamGroup ? 'down' : 'right'}`} style={{ fontSize: 9 }} aria-hidden="true"></i>
                                        Parameters ({allScalarParams.length})
                                      </button>
                                      {openParamGroup && (
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5, marginTop: 4 }}>
                                          {allScalarParams.map(p => (
                                            <div key={p.id} className="model-param-cell">
                                              <span className="model-param-name">
                                                {/* ↻ marks a formula that names its own parameter. */}
                                                {p.stateful && <span style={{ color: 'rgba(var(--c-amber-rgb),0.9)', marginRight: 3 }} title="Builds on its own previous value">↻</span>}
                                                {p.name.replace(/_/g, ' ')}
                                              </span>
                                              <span className="model-param-val">{(p.value as number).toFixed(2)}</span>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>

            </div>


          </div>
        </main>
      </div>

      {creatingState && (
        <EditStateModal
          mode="create"
          onClose={() => setCreatingState(false)}
          onSaved={() => { setCreatingState(false); void fetchAll() }}
        />
      )}

      {creatingOperation && (
        <CreateOperationModal
          states={states}
          token={getAccessToken() ?? ''}
          onScheduled={() => { setCreatingOperation(false); void fetchAll() }}
          onClose={() => setCreatingOperation(false)}
        />
      )}

      {creatingActionForOperationId !== null && (
        <ActionModal
          operationId={creatingActionForOperationId}
          operationName={operations.find(op => op.id === creatingActionForOperationId)?.name ?? `Run #${creatingActionForOperationId}`}
          stateId={featuredState?.id}
          onClose={() => setCreatingActionForOperationId(null)}
          onSaved={() => { setCreatingActionForOperationId(null); void fetchAll() }}
        />
      )}

      {checkpointsModalOpen && typeof document !== 'undefined' && createPortal(
        <div className="checkpoint-modal-backdrop" style={{ display: 'flex' }} onClick={() => setCheckpointsModalOpen(false)}>
          <div className="checkpoint-modal-sheet" onClick={e => e.stopPropagation()}>
            <div className="panel-header">
              <Link href="/dashboard" className="panel-title" onClick={() => setCheckpointsModalOpen(false)}>
                <Clock size={13} strokeWidth={1.8} style={{ flexShrink: 0 }} aria-hidden="true" />
                Checkpoints
              </Link>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <select
                  value={checkpointDateFilter}
                  onChange={e => setCheckpointDateFilter(e.target.value as typeof checkpointDateFilter)}
                  style={{ fontFamily: 'var(--font-mono)', fontSize: 9.5, color: 'var(--ink3)', background: 'var(--bg2)', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '2px 6px', cursor: 'pointer', outline: 'none' }}
                >
                  <option value="today">Today</option>
                  <option value="7d">Last 7 days</option>
                  <option value="30d">Last 30 days</option>
                  <option value="all">All time</option>
                </select>
                <button onClick={() => setCheckpointsModalOpen(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ink3)', display: 'flex', alignItems: 'center' }}>
                  <i className="ti ti-x" style={{ fontSize: 13 }} aria-hidden="true"></i>
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, padding: '8px 16px' }}>
              <input
                type="text"
                value={checkpointSearch}
                onChange={e => setCheckpointSearch(e.target.value)}
                placeholder="Search checkpoints…"
                style={{ flex: 1, minWidth: 0, fontSize: 11, color: 'var(--ink)', background: 'var(--bg2)', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '4px 9px', outline: 'none' }}
              />
              <select
                value={checkpointModelFilter}
                onChange={e => setCheckpointModelFilter(e.target.value)}
                style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--ink3)', background: 'var(--bg2)', border: '1px solid var(--line2)', borderRadius: 'var(--radius)', padding: '3px 7px', cursor: 'pointer', outline: 'none', maxWidth: 140 }}
              >
                <option value="all">All models</option>
                {checkpointModels.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            <div style={{ overflowY: 'auto', flex: 1 }}>
              {filteredCheckpoints.length === 0 ? (
                <div className="empty-state">No checkpoints{checkpointDateFilter !== 'all' ? ' in this period' : ' yet'}</div>
              ) : filteredCheckpoints.map(checkpoint => (
                <CheckpointCard
                  key={checkpoint.id}
                  checkpoint={checkpoint}
                  expanded={expandedCheckpoints.has(checkpoint.id)}
                  onToggleExpand={() => toggleCheckpointExpand(checkpoint.id)}
                  onNavigate={() => setCheckpointsModalOpen(false)}
                />
              ))}
            </div>
          </div>
        </div>,
        document.body
      )}

      {editingState && (
        <EditStateModal
          mode="edit"
          state={editingState}
          onClose={() => setEditingState(null)}
          onSaved={() => { setEditingState(null); void fetchAll() }}
        />
      )}

      <ConfirmModal
        open={deletingState !== null}
        title={`Delete "${deletingState?.name}"?`}
        description="This action cannot be undone."
        confirmLabel="Delete"
        onConfirm={async () => {
          if (!deletingState) return
          const token = getAccessToken() ?? ''
          await deleteState({ headers: { Authorization: `Bearer ${token}` }, path: { state_id: deletingState.id } })
          setDeletingState(null)
          void fetchAll()
        }}
        onCancel={() => setDeletingState(null)}
      />

      <AIChatWidget
        stateId={featuredState?.id ?? null}
        sessionId="os-central"
        openTrigger={agentTrigger}
        openMessage={agentMessage}
        zIndex={500}
      />
      <UserSettingsWidget />
      <SpotlightCodePrompt
        open={spotlight.promptOpen}
        onClose={() => spotlight.setPromptOpen(false)}
        onSubmit={spotlight.submitCode}
      />
      {blueprintsOpen && typeof document !== 'undefined' && createPortal(
        <BlueprintPickerModal
          onClose={() => setBlueprintsOpen(false)}
          onSuccess={() => { setBlueprintsOpen(false); void fetchAll() }}
        />,
        document.body
      )}
    </>
  )
}
