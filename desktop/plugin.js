/**
 * Quota Deck — live subscription quota for every AI provider Hermes can
 * route to, per profile (and across all enabled profiles), in the Hermes desktop.
 *
 * Scope (deliberately narrow): subscription quota windows only — provider,
 * plan, window, % remaining, reset countdown. No token counting, no cost
 * estimates, no time-window filters.
 *
 * Backend: ~/.hermes/plugins/quota-deck/dashboard/plugin_api.py
 * Read-only. No secrets ever reach the UI.
 */
import {
  Button,
  Codicon,
  EmptyState,
  ErrorState,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  atom,
  haptic,
  host,
  useQuery,
  useValue
} from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'
import { useEffect, useState } from 'react'

const ID = 'quota-deck'
const ROUTE = '/quota-deck'
const REFRESH_PAGE_MS = 120_000

let rest = null
let storage = null

// Per-profile pending refresh flags. A single global boolean would be consumed
// by whichever profile's query ran first, so a refresh of two profiles would
// only refresh one of them (and could leak refresh=1 onto an unrelated query).
const pendingRefreshes = new Set()

// At most two `/usage` reads in flight at once; extra profiles wait in FIFO order.
const MAX_CONCURRENT_USAGE = 2
let activeUsageReads = 0
const queuedUsageReads = []
const inflightUsage = new Map()

// Providers the user has hidden — plugin-scoped.
const HIDDEN_KEY = 'hidden-providers-v1'
const $hidden = atom([])

// "Critical only" filter — plugin-scoped. Off by default, and the default off
// state writes nothing: the key is set only when the user presses the toggle.
const CRITICAL_KEY = 'critical-only-v1'
const $criticalOnly = atom(false)

// Selected profile — plugin-scoped. Empty means "whatever this backend runs as".
const PROFILE_KEY = 'selected-profile-v1'
const $profile = atom('')

// "All profiles" view — the default on a fresh session: every enabled profile is
// stacked on one page. useProfileSelection falls back to the single view when
// fewer than two profiles have the plugin enabled. The picker value is a
// sentinel that cannot be a profile name.
const ALL_PROFILES = '__all__'
const $allProfiles = atom(true)

// Which view the picker was left on, so a deliberate single-profile choice
// survives a restart. Unset (first run) means All profiles.
const VIEW_KEY = 'view-mode-v1'

// The user's own card order, per profile — plugin-scoped (SPEC S11). Shaped
// `{ "<profile key>": ["<provider id>", …] }` where the profile key is the same
// `usageKey(profile)` the page already uses for `/usage`. Written **only** on a
// drag, a keyboard move or a reset; a first render leaves storage untouched.
const CARD_ORDER_KEY = 'card-order-v1'
const $cardOrder = atom({})

// The drag in flight, module level on purpose (the `pendingRefreshes` pattern):
// the test harness renders once and calls onDragStart → onDragOver → onDrop by
// hand, so the hand-off between those three handlers cannot live in React state,
// and the decision is made from the two provider ids alone — never from
// getBoundingClientRect or any other real-DOM API.
let draggedCard = null

function persistHidden(ids) {
  $hidden.set(ids)
  try {
    storage?.set(HIDDEN_KEY, ids)
  } catch {
    /* keep the in-memory list when storage is unavailable */
  }
}

function persistCriticalOnly(on) {
  const value = Boolean(on)
  $criticalOnly.set(value)
  try {
    storage?.set(CRITICAL_KEY, value)
  } catch {
    /* the in-memory filter still works when storage is unavailable */
  }
}

function hideProvider(id) {
  const current = $hidden.get()
  if (!current.includes(id)) persistHidden([...current, id])
}

function unhideProvider(id) {
  persistHidden($hidden.get().filter(value => value !== id))
}

function unhideAll() {
  persistHidden([])
}

function selectProfile(name) {
  const value = String(name || '')
  $profile.set(value)
  try {
    storage?.set(PROFILE_KEY, value)
  } catch {
    /* in-memory selection still works for this session */
  }
}

function selectAllProfiles(on) {
  const value = Boolean(on)
  $allProfiles.set(value)
  try {
    storage?.set(VIEW_KEY, value ? ALL_PROFILES : 'single')
  } catch {
    /* in-memory selection still works for this session */
  }
}

// Picker selection: "All profiles" only flips the view; the last single profile
// ($profile) stays stored so switching back to it is one click.
function selectFromPicker(value) {
  if (value === ALL_PROFILES) {
    selectAllProfiles(true)
    return
  }
  selectAllProfiles(false)
  selectProfile(value)
}

function profileQueryFor(row, selected) {
  // The server profile follows the same `/usage` vs `/usage?profile=<name>` key
  // its single view already uses, so the shared query is not duplicated.
  return row?.is_server && !selected ? '' : String(row?.name || '')
}

function usageKey(profile) {
  return profile || 'server'
}

function markUsageRefresh(key) {
  pendingRefreshes.add(key)
}

function consumeUsageRefresh(key) {
  const had = pendingRefreshes.has(key)
  pendingRefreshes.delete(key)
  return had
}

// ---------------------------------------------------------------- formatters

// Timestamps render in the profile's Hermes timezone (the backend's `timezone`
// field), never a hardcoded one. An empty/missing zone means "this machine's own
// zone", which is what a browser left to its defaults already gives us.
const _stampFormats = new Map()

function stampFormat(tz) {
  const key = typeof tz === 'string' ? tz.trim() : ''
  const cached = _stampFormats.get(key)
  if (cached) return cached
  const options = {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short'
  }
  let formatter
  try {
    formatter = new Intl.DateTimeFormat(undefined, key ? { ...options, timeZone: key } : options)
  } catch {
    // A stale or unsupported IANA name must not sink the page — use the local zone.
    formatter = new Intl.DateTimeFormat(undefined, options)
  }
  _stampFormats.set(key, formatter)
  return formatter
}

/** `08 Nov, 02:49 pm AEDT` — the locale's own date/time order plus the zone
 *  abbreviation, so the label never claims a zone it isn't showing. */
function fmtWhen(iso, tz) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const parts = stampFormat(tz).formatToParts(d)
  const zone = parts.find(part => part.type === 'timeZoneName')?.value || ''
  const stamp = parts
    .filter(part => part.type !== 'timeZoneName')
    .map(part => part.value)
    .join('')
    .trim()
    .replace(/[,\s]+$/, '')
  return zone ? `${stamp} ${zone}` : stamp
}

function resetLabel(iso, tz) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const seconds = Math.round((d.getTime() - Date.now()) / 1000)
  if (seconds <= 0) return 'resets now'
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rel = days ? `in ${days}d ${hours}h` : hours ? `in ${hours}h ${minutes}m` : `in ${minutes}m`
  return `resets ${rel} · ${fmtWhen(iso, tz)}`
}

function pct(value) {
  if (value === null || value === undefined) return '—'
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  // Whole numbers stay whole; a fractional reading keeps up to two decimals so a
  // 28.82% window is never rounded into the 30% band it is not in (SPEC S1).
  const rounded = Math.round(n * 100) / 100
  return Number.isInteger(rounded) ? `${Math.round(n)}%` : `${rounded}%`
}

/** Tone by REMAINING quota, on the displayed (rounded) percentage so colour and
 *  label always agree: 0% red, 1–30% orange, above 30% green. */
function toneFor(remaining) {
  if (remaining === null || remaining === undefined || Number.isNaN(Number(remaining))) return 'muted'
  const shown = Math.round(Number(remaining))
  if (shown <= 0) return 'red'
  if (shown <= 30) return 'orange'
  return 'green'
}

const TONE_COLOR = {
  red: 'var(--ui-red)',
  orange: 'var(--ui-orange)',
  green: 'var(--ui-green)',
  muted: 'var(--ui-text-tertiary)'
}

function profileLabel(row) {
  if (!row) return 'profile'
  return `${row.name}${row.is_default ? ' · default' : ''}${row.gateway_running ? ' · up' : ''}`
}

/**
 * The provider's BINDING window: the one with the lowest `remaining_percent`
 * (ties keep the earlier window in payload order), or null when it reports no
 * numeric window. This single helper drives the card hero and its label suffix —
 * windows are never summed or averaged (SPEC S1).
 */
function bindingWindowOf(provider) {
  let worst = null
  for (const window of provider?.quota?.windows || []) {
    const remaining = window.remaining_percent
    if (remaining === null || remaining === undefined) continue
    if (worst === null || remaining < worst.remaining) {
      worst = {
        remaining,
        provider: provider.label,
        window: window.label,
        reset_at: window.reset_at || null
      }
    }
  }
  return worst
}

// ---------------------------------------------------------------- runway (S10)

// A draining window says more than a snapshot. The page already re-reads
// `/usage` every 120 s while it is open, so the samples come from reads that
// happen anyway: no extra network call, no persistence, no daemon (SPEC S10).
const RUNWAY_MAX_SAMPLES = 48
const RUNWAY_HISTORY_MS = 6 * 60 * 60 * 1000
const RUNWAY_SAMPLE_GAP_MS = 30_000
const RUNWAY_MIN_SPAN_MS = 5 * 60_000
const RUNWAY_MIN_DROP_PP = 0.5

// Key → [{ t, remaining }], oldest first. Module level and memory only: it dies
// with the page. The profile is part of the key because two profiles can expose
// the same provider id with the same window label and reset time, and mixing
// their samples would invent a slope neither of them had.
const runwayHistory = new Map()

const RUNWAY_SEP = '\u0000'

function runwayKey(profile, providerId, label, resetAt) {
  return [profile || '', providerId || '', label || '', resetAt || ''].join(RUNWAY_SEP)
}

function pruneRunwayHistory(now) {
  const cutoff = now - RUNWAY_HISTORY_MS
  for (const [key, ring] of runwayHistory) {
    while (ring.length && ring[0].t < cutoff) ring.shift()
    if (!ring.length) runwayHistory.delete(key)
  }
}

/** One sample per provider window for every successful `/usage` payload. */
function recordRunwaySamples(data, profile) {
  const providers = data?.providers
  if (!Array.isArray(providers)) return
  const now = Date.now()
  for (const provider of providers) {
    for (const window of provider?.quota?.windows || []) {
      const raw = window?.remaining_percent
      if (raw === null || raw === undefined) continue
      const remaining = Number(raw)
      if (!Number.isFinite(remaining)) continue
      const key = runwayKey(profile, provider?.id, window?.label, window?.reset_at)
      const ring = runwayHistory.get(key) || []
      const last = ring[ring.length - 1]
      // The same payload rendered again (a toggle, a hover, a second pane) is
      // not a new reading, so it must not become a sample.
      if (last && now - last.t < RUNWAY_SAMPLE_GAP_MS) {
        runwayHistory.set(key, ring)
        continue
      }
      ring.push({ t: now, remaining })
      while (ring.length > RUNWAY_MAX_SAMPLES) ring.shift()
      runwayHistory.set(key, ring)
    }
  }
  pruneRunwayHistory(now)
}

/** `3h 12m`, `4h`, `2d 3h` — never `4h 0m`. */
function fmtSpan(ms) {
  const total = Math.max(1, Math.round(ms / 60_000))
  const days = Math.floor(total / 1440)
  const hours = Math.floor((total % 1440) / 60)
  const minutes = total % 60
  if (days) return hours ? `${days}d ${hours}h` : `${days}d`
  if (hours) return minutes ? `${hours}h ${minutes}m` : `${hours}h`
  return `${minutes}m`
}

/**
 * SPEC S10: does the binding window run dry before it resets? Returns null
 * unless the evidence is all there — at least two samples, a span of 5 min or
 * more, a drop above 0.5 pp, a numeric reading now, and a reset still in the
 * future. Nothing shorter than that is turned into a forecast, and the line is
 * simply absent when it cannot be justified.
 */
function runwayFor(provider, profile) {
  const binding = bindingWindowOf(provider)
  if (!binding) return null
  const remaining = Number(binding.remaining)
  if (!Number.isFinite(remaining)) return null
  const resetMs = binding.reset_at ? new Date(binding.reset_at).getTime() : NaN
  if (!Number.isFinite(resetMs)) return null
  const now = Date.now()
  if (resetMs <= now) return null
  const ring = runwayHistory.get(runwayKey(profile, provider?.id, binding.window, binding.reset_at))
  if (!ring || ring.length < 2) return null
  const oldest = ring[0]
  const newest = ring[ring.length - 1]
  const span = newest.t - oldest.t
  if (span < RUNWAY_MIN_SPAN_MS) return null
  const drop = oldest.remaining - newest.remaining
  if (!(drop > RUNWAY_MIN_DROP_PP)) return null
  // Same reading the hero shows: the pace is judged against the window's own
  // remaining quota, measured from now.
  const msToEmpty = Math.max(0, remaining) / (drop / span)
  const resetInMs = resetMs - now
  const tone = toneFor(remaining)
  if (msToEmpty >= resetInMs) return { tone, text: 'Runway: lasts until reset at this pace' }
  return {
    tone,
    text: `Runway: out in ${fmtSpan(msToEmpty)} — before it resets (in ${fmtSpan(resetInMs)})`
  }
}

// ---------------------------------------------------------------- data hooks

function usagePath(profile, refresh) {
  const params = []
  if (profile) params.push(`profile=${encodeURIComponent(profile)}`)
  if (refresh) params.push('refresh=1')
  return params.length ? `/usage?${params.join('&')}` : '/usage'
}

/** The profile list comes from the server's own backend (no `?profile=`), so it survives a failing selected profile. */
function useProfiles() {
  return useQuery({
    queryKey: [ID, 'profiles'],
    queryFn: () => rest('/profiles'),
    refetchOnMount: 'always',
    staleTime: 30_000,
    retry: 1
  })
}

/**
 * Selected profile resolved against the enabled list: a stored profile that is missing or
 * disabled falls back to the server profile ('') and the stored value is cleared.
 */
function useProfileSelection() {
  const stored = useValue($profile)
  const allRequested = useValue($allProfiles)
  const { data } = useProfiles()
  const rows = Array.isArray(data?.profiles) ? data.profiles : null
  const enabled = rows ? rows.filter(row => row.plugin_enabled !== false) : []
  const server = rows ? rows.find(row => row.is_server) || null : null
  const invalid = Boolean(stored && rows && !enabled.some(row => row.name === stored))
  useEffect(() => {
    if (invalid) selectProfile('')
  }, [invalid])
  // The All view needs at least two enabled profiles; with fewer, fall back to
  // the normal single-profile view (and never query anything disabled). This
  // fallback is silent on purpose: the stored view preference is left alone, so
  // enabling a second profile later restores the All default instead of a
  // "single" that only ever existed because there was nothing to stack.
  useEffect(() => {
    if (allRequested && rows && enabled.length < 2) $allProfiles.set(false)
  }, [allRequested, rows, enabled.length])
  const allActive = Boolean(allRequested && enabled.length >= 2)
  return { selected: invalid ? '' : stored, enabled, server, allActive }
}

function runUsageRead(task) {
  return new Promise((resolve, reject) => {
    const start = () => {
      activeUsageReads += 1
      let pending
      try {
        pending = Promise.resolve(task())
      } catch (error) {
        pending = Promise.reject(error)
      }
      const release = () => {
        activeUsageReads -= 1
        const next = queuedUsageReads.shift()
        if (next) next()
      }
      pending.then(
        value => {
          release()
          resolve(value)
        },
        error => {
          release()
          reject(error)
        }
      )
    }
    if (activeUsageReads < MAX_CONCURRENT_USAGE) start()
    else queuedUsageReads.push(start)
  })
}

/** One `/usage` read per profile at a time: identical concurrent reads share the
 *  in-flight promise, the refresh flag is consumed only by that profile, and the
 *  queue caps concurrent backend reads at MAX_CONCURRENT_USAGE. */
function fetchUsage(profile) {
  const key = usageKey(profile)
  const inflight = inflightUsage.get(key)
  if (inflight) return inflight
  const refresh = consumeUsageRefresh(key)
  let request
  request = runUsageRead(() => rest(usagePath(profile, refresh))).finally(() => {
    if (inflightUsage.get(key) === request) inflightUsage.delete(key)
  })
  inflightUsage.set(key, request)
  return request
}

function useUsage(profile, intervalMs) {
  const key = usageKey(profile)
  return useQuery({
    queryKey: [ID, 'usage', key],
    queryFn: () => fetchUsage(profile),
    refetchInterval: intervalMs,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    staleTime: 30_000,
    retry: 1,
    // Keep the last data across a refetch of the SAME profile; after a profile switch show the
    // loading state rather than the previous profile's quota under the new name (TanStack v5
    // passes the previous query as the second argument).
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey?.[2] === key ? previous : undefined
  })
}

// ---------------------------------------------------------------- components

/** `HH:MM` (24h) in the profile's timezone; falls back to the local zone. */
function fmtClock(iso, tz) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const options = { hour: '2-digit', minute: '2-digit', hour12: false }
  const key = typeof tz === 'string' ? tz.trim() : ''
  try {
    return new Intl.DateTimeFormat(undefined, key ? { ...options, timeZone: key } : options).format(d)
  } catch {
    return new Intl.DateTimeFormat(undefined, options).format(d)
  }
}

/** `Resets in 4h 1m` (the absolute time goes in a tooltip), or null without a reset. */
function resetIn(iso) {
  const label = resetLabel(iso, '')
  if (!label) return null
  const rel = label.split(' · ')[0]
  return rel.charAt(0).toUpperCase() + rel.slice(1)
}

// The four surfaces a provider can render on (SPEC S2/S3).
const SURFACES = ['quota', 'attention', 'balance', 'none']

/**
 * Which surface this provider renders on. The backend marks it (`surface`); a
 * backend started before v1.1 does not, and then the legacy derivation applies:
 * a numeric window means a quota card, anything else is the no-quota list.
 */
function surfaceOf(provider) {
  const declared = provider?.surface
  if (typeof declared === 'string' && SURFACES.includes(declared)) return declared
  return bindingWindowOf(provider) !== null ? 'quota' : 'none'
}

/** "Tracked" = a quota card OR an attention card: a failing provider must never
 *  silently shrink the count (SPEC S2). */
function isTracked(provider) {
  const surface = surfaceOf(provider)
  return surface === 'quota' || surface === 'attention'
}

/** SPEC S9: a provider is "in trouble" when it failed (attention cards are
 *  critical by definition) or when its binding window sits in the orange band.
 *  The boundary is the exact one `toneFor` colours with, so the filter and the
 *  colours can never disagree. */
function isCritical(provider) {
  const surface = surfaceOf(provider)
  if (surface === 'attention') return true
  if (surface !== 'quota') return false
  const binding = bindingWindowOf(provider)
  if (!binding) return false
  return Math.round(Number(binding.remaining)) <= 30
}

/**
 * SPEC S8: the one grid renders in urgency order — attention cards first, then
 * quota cards by their binding window's `remaining_percent` ascending. Ties keep
 * payload order (stable), and the order is computed over the WHOLE provider list
 * so hiding a card never reorders the rest.
 */
function orderByUrgency(providers) {
  const remainingOf = provider => {
    const binding = bindingWindowOf(provider)
    if (!binding) return Number.POSITIVE_INFINITY
    const value = Number(binding.remaining)
    return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY
  }
  return providers
    .map((provider, index) => ({ provider, index, attention: surfaceOf(provider) === 'attention' }))
    .sort((left, right) => {
      if (left.attention !== right.attention) return left.attention ? -1 : 1
      if (!left.attention) {
        const delta = remainingOf(left.provider) - remainingOf(right.provider)
        if (delta !== 0) return delta
      }
      return left.index - right.index
    })
    .map(entry => entry.provider)
}

// ---------------------------------------------------------- card order (S11)

/** The stored preference, defensively copied: a malformed value is ignored, never repaired in storage. */
function cardOrderMap() {
  const value = $cardOrder.get()
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function savedOrderFor(profileKey) {
  const list = cardOrderMap()[profileKey]
  return Array.isArray(list) ? list.filter(id => typeof id === 'string') : []
}

function persistCardOrder(map) {
  $cardOrder.set(map)
  try {
    storage?.set(CARD_ORDER_KEY, map)
  } catch {
    /* the in-memory order still applies when storage is unavailable */
  }
}

/** Only the grid's own cards take part: balance rows and the no-quota list keep their place. */
function onGridSurface(provider) {
  const surface = surfaceOf(provider)
  return surface === 'quota' || surface === 'attention'
}

/**
 * The order the pane renders in: the saved list works as a **prefix**, and every
 * provider it does not name is appended in urgency order (SPEC S11) — a provider
 * added after the user arranged the grid shows up at the end, never vanishes.
 */
function applySavedOrder(providers, profileKey) {
  const saved = savedOrderFor(profileKey)
  if (!saved.length) return providers
  const byId = new Map(providers.map(provider => [provider.id, provider]))
  const result = []
  for (const id of saved) {
    const provider = byId.get(id)
    if (!provider) continue
    result.push(provider)
    byId.delete(id)
  }
  for (const provider of providers) {
    if (byId.delete(provider.id)) result.push(provider)
  }
  return result
}

/** The pane's whole grid order — hidden and Critical-only filtering never enters this. */
function gridOrderFor(providers, profileKey) {
  return applySavedOrder(orderByUrgency(providers).filter(onGridSurface), profileKey)
}

function writeCardOrder(profileKey, ids) {
  persistCardOrder({ ...cardOrderMap(), [profileKey]: ids })
}

/** One click back to S8: drop this profile's entry and nothing else (SPEC S11). */
function resetCardOrder(profileKey) {
  const map = cardOrderMap()
  if (!Object.hasOwn(map, profileKey)) return
  const next = { ...map }
  delete next[profileKey]
  persistCardOrder(next)
}

function beginCardDrag(profileKey, providerId) {
  draggedCard = { profileKey, providerId }
}

function endCardDrag() {
  draggedCard = null
}

/** Drop `providerId` onto `targetId`: the dragged card takes the target's position. */
function dropCardOn(profileKey, targetId, providers) {
  const drag = draggedCard
  if (!drag || drag.profileKey !== profileKey || drag.providerId === targetId) return false
  const ids = gridOrderFor(providers, profileKey).map(provider => provider.id)
  const from = ids.indexOf(drag.providerId)
  const to = ids.indexOf(targetId)
  if (from < 0 || to < 0) return false
  ids.splice(from, 1)
  ids.splice(to, 0, drag.providerId)
  writeCardOrder(profileKey, ids)
  endCardDrag()
  return true
}

/** Keyboard path: one position per press, clamped at the ends, same write as a drop. */
function moveCardBy(profileKey, providerId, delta, providers) {
  const ids = gridOrderFor(providers, profileKey).map(provider => provider.id)
  const from = ids.indexOf(providerId)
  if (from < 0) return false
  const to = Math.max(0, Math.min(ids.length - 1, from + delta))
  if (to === from) return false
  ids.splice(from, 1)
  ids.splice(to, 0, providerId)
  writeCardOrder(profileKey, ids)
  return true
}

/** Does this pane actually differ from S8? An entry that already spells urgency order is not a custom order. */
function hasCustomOrder(providers, profileKey) {
  if (!savedOrderFor(profileKey).length) return false
  const urgency = orderByUrgency(providers).filter(onGridSurface)
  if (!urgency.length) return false
  const applied = applySavedOrder(urgency, profileKey)
  return applied.map(provider => provider.id).join('\u0000') !== urgency.map(provider => provider.id).join('\u0000')
}

/** Why a provider has no live quota: its reason, else its details, else a plain note. */
function noQuotaReason(provider) {
  const reason = provider.quota?.unavailable_reason
  if (reason) return reason
  const details = provider.quota?.details || []
  return details.length ? details.join(' · ') : 'No quota windows reported.'
}

// Action buttons are subtle and fully visible on card hover or keyboard focus.
const ACTION_CLASS =
  'flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
// Hidden items dim their content only; the actions stay fully visible so Unhide is easy to find.
const ACTION_CLASS_HIDDEN = 'flex shrink-0 items-center gap-0.5'
const DIM_STYLE = { opacity: 0.6 }

const ICON_BUTTON_CLASS =
  'grid size-6 place-items-center rounded-[5px] text-(--ui-text-tertiary) hover:bg-(--ui-bg-tertiary) hover:text-(--ui-text-primary) focus-visible:opacity-100'

function IconButton({ title, label, icon, glyph, onClick, active }) {
  return jsx('button', {
    type: 'button',
    title,
    'aria-label': label,
    className: ICON_BUTTON_CLASS,
    style: active ? { color: 'var(--ui-accent)' } : undefined,
    onClick: () => {
      haptic('tap')
      onClick()
    },
    children: glyph || jsx(Codicon, { name: icon })
  })
}

// The grip on a card header (SPEC S11): the ONLY draggable element, so text
// selection, `Details` and the hide button keep working untouched. It is a real
// button so it is focusable and the keyboard path (← →) has an owner.
const HANDLE_CLASS =
  'grid size-5 shrink-0 cursor-grab place-items-center rounded-[5px] border border-(--ui-stroke-secondary) text-(--ui-text-quaternary) hover:bg-(--ui-bg-tertiary) hover:text-(--ui-text-secondary) focus-visible:text-(--ui-text-primary) active:cursor-grabbing'

function ReorderHandle({ provider, profileKey, providers }) {
  return jsx('button', {
    type: 'button',
    draggable: true,
    'aria-label': `Reorder ${provider.label}`,
    title: 'Drag onto another card, or press ← / → to move',
    className: HANDLE_CLASS,
    onDragStart: event => {
      event?.stopPropagation?.()
      beginCardDrag(profileKey, provider.id)
      const transfer = event?.dataTransfer
      if (transfer) {
        try {
          transfer.effectAllowed = 'move'
          transfer.setData('text/plain', provider.id)
        } catch {
          /* the module-level drag state already carries the decision */
        }
      }
    },
    onDragEnd: () => endCardDrag(),
    onKeyDown: event => {
      const key = event?.key
      const delta = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0
      if (!delta) return
      event?.preventDefault?.()
      event?.stopPropagation?.()
      moveCardBy(profileKey, provider.id, delta, providers)
    },
    // The theme's own grip codicon: no extra dependency, and the handle carries
    // no text of its own (its accessible name is the aria-label above).
    children: jsx(Codicon, { name: 'gripper' })
  })
}

// The card itself is the drop zone (never the whole grid): the drop handler
// knows its own provider id, so the move is decided from the two ids alone.
function dropTargetProps(provider, profileKey, providers) {
  return {
    onDragOver: event => {
      event?.preventDefault?.()
      event?.stopPropagation?.()
    },
    onDrop: event => {
      event?.preventDefault?.()
      event?.stopPropagation?.()
      dropCardOn(profileKey, provider.id, providers)
    }
  }
}

function HideButton({ provider, isHidden }) {
  return jsx(IconButton, {
    title: isHidden ? 'Show this provider again' : 'Hide this provider',
    label: isHidden ? `Unhide ${provider.label}` : `Hide ${provider.label}`,
    icon: isHidden ? 'eye' : 'close',
    onClick: () => (isHidden ? unhideProvider(provider.id) : hideProvider(provider.id))
  })
}

function QuotaWindow({ window, tz }) {
  const remaining = window.remaining_percent
  if (remaining === null || remaining === undefined) {
    return jsxs('div', {
      className: 'flex items-baseline justify-between gap-2 text-xs',
      children: [
        jsx('span', { className: 'text-(--ui-text-secondary)', children: window.label }),
        jsx('span', { className: 'text-(--ui-text-quaternary)', children: window.detail || 'unlimited' })
      ]
    })
  }
  const color = TONE_COLOR[toneFor(remaining)]
  const reset = resetIn(window.reset_at)
  const when = fmtWhen(window.reset_at, tz)
  return jsxs('div', {
    className: 'flex flex-col gap-1.5 text-xs',
    children: [
      jsxs('div', {
        className: 'flex items-baseline justify-between gap-2',
        children: [
          jsx('span', { className: 'text-(--ui-text-secondary)', children: window.label }),
          jsx('span', {
            className: 'font-semibold tabular-nums',
            style: { color },
            children: pct(remaining)
          })
        ]
      }),
      jsx('div', {
        className: 'h-1.5 w-full overflow-hidden rounded-[3px]',
        style: { background: 'var(--ui-stroke-secondary)' },
        children: jsx('div', {
          className: 'h-full rounded-[3px]',
          style: { width: `${Math.max(0, Math.min(100, Math.round(Number(remaining))))}%`, background: color }
        })
      }),
      reset || window.detail
        ? jsxs('div', {
            className: 'text-[0.6875rem] text-(--ui-text-quaternary)',
            children: [
              reset ? jsx('span', { title: when || undefined, children: reset }, 'reset') : null,
              reset && window.detail ? ' · ' : null,
              window.detail ? jsx('span', { children: window.detail }, 'detail') : null
            ]
          })
        : null
    ]
  })
}

function ProviderCard({ provider, isHidden, tz, profileKey, providers }) {
  const windows = provider.quota?.windows || []
  const details = provider.quota?.details || []
  // The big number and its label suffix read the binding (worst) window.
  const hero = bindingWindowOf(provider)
  const plan = provider.quota?.plan
  // The pace line speaks for that same binding window and never rewrites the
  // hero's number (SPEC S10).
  const runway = runwayFor(provider, profileKey)

  return jsxs('div', {
    'data-surface': 'quota',
    className: 'group flex flex-col gap-3.5 rounded-[10px] border border-(--ui-stroke-secondary) p-4',
    style: { background: 'var(--ui-bg-card)' },
    ...dropTargetProps(provider, profileKey, providers),
    children: [
      jsxs('div', {
        className: 'flex items-center gap-2',
        children: [
          jsx(ReorderHandle, { provider, profileKey, providers }),
          jsx('span', { className: 'text-[0.8125rem] font-semibold', style: isHidden ? DIM_STYLE : undefined, children: provider.label }),
          plan ? jsx('span', { className: 'text-[0.6875rem] text-(--ui-text-tertiary)', style: isHidden ? DIM_STYLE : undefined, children: plan }) : null,
          jsx('span', { className: 'flex-1' }),
          jsx('span', {
            className: isHidden ? ACTION_CLASS_HIDDEN : ACTION_CLASS,
            children: jsx(HideButton, { provider, isHidden }, 'hide')
          })
        ]
      }),
      hero
        ? jsxs('div', {
            className: 'flex items-baseline gap-2.5',
            style: isHidden ? DIM_STYLE : undefined,
            children: [
              jsx('span', {
                className: 'font-semibold leading-none tabular-nums',
                style: { fontSize: 30, color: TONE_COLOR[toneFor(hero.remaining)] },
                children: pct(hero.remaining)
              }),
              jsx('span', { className: 'text-xs text-(--ui-text-tertiary)', children: `left · ${hero.window}` })
            ]
          })
        : null,
      // The pace line only exists with evidence; without it there is no node at
      // all — never an empty placeholder row (SPEC S10).
      runway
        ? jsx('div', {
            className: 'text-[0.6875rem] font-medium',
            style: { color: TONE_COLOR[runway.tone], opacity: isHidden ? DIM_STYLE.opacity : 1 },
            children: runway.text
          })
        : null,
      jsx('div', {
        className: 'flex flex-col gap-3.5',
        style: isHidden ? DIM_STYLE : undefined,
        children: windows.map((window, index) => jsx(QuotaWindow, { window, tz }, index))
      }),
      details.length
        ? jsxs('details', {
            style: isHidden ? DIM_STYLE : undefined,
            className: 'border-t border-(--ui-stroke-secondary) pt-2 text-xs text-(--ui-text-tertiary)',
            children: [
              jsx('summary', { className: 'cursor-pointer text-(--ui-text-quaternary)', children: 'Details' }),
              jsx('ul', {
                className: 'mt-2 flex list-none flex-col gap-1 p-0',
                children: details.map((detail, index) => jsx('li', { children: detail }, index))
              })
            ]
          })
        : null
    ]
  })
}

/** A failing provider keeps its place in the grid and shouts (SPEC S2). Only the
 *  reason class travels on the wire, never exception text or stderr. */
function AttentionCard({ provider, isHidden, tz, profileKey, providers }) {
  const reason = provider.quota?.unavailable_reason || 'No quota data reported.'
  // Auth/credential failures are red; a plain transport or timeout failure is amber.
  const severe = /\b(401|403)\b|auth|credential|expired|rejected|signed in/i.test(reason)
  const accent = severe ? 'var(--ui-red)' : 'var(--ui-orange)'
  const plan = provider.quota?.plan
  return jsxs('div', {
    'data-surface': 'attention',
    className: 'group flex flex-col gap-2 rounded-[10px] border p-4',
    style: { background: 'var(--ui-bg-card)', borderColor: accent },
    ...dropTargetProps(provider, profileKey, providers),
    children: [
      jsxs('div', {
        className: 'flex items-center gap-2',
        children: [
          jsx(ReorderHandle, { provider, profileKey, providers }),
          jsx('span', { className: 'text-[0.8125rem] font-semibold', style: isHidden ? DIM_STYLE : undefined, children: provider.label }),
          plan ? jsx('span', { className: 'text-[0.6875rem] text-(--ui-text-tertiary)', children: plan }) : null,
          jsx('span', { className: 'flex-1' }),
          jsxs('span', {
            className: isHidden ? ACTION_CLASS_HIDDEN : ACTION_CLASS,
            children: [jsx(HideButton, { provider, isHidden }, 'hide')]
          })
        ]
      }),
      jsx('span', {
        className: 'text-[0.6875rem] font-semibold uppercase tracking-wider',
        style: { color: accent, opacity: isHidden ? DIM_STYLE.opacity : 1 },
        children: 'Quota unavailable'
      }),
      jsx('span', {
        className: 'text-xs text-(--ui-text-tertiary)',
        style: isHidden ? DIM_STYLE : undefined,
        children: reason
      }),
      jsx('span', { className: 'text-[0.6875rem] text-(--ui-text-quaternary)', children: 'Retrying on every refresh.' })
    ]
  })
}

/** A provider with real money/credits but no quota window: numbers, never a bar. */
function BalanceRow({ provider, isHidden }) {
  const details = provider.quota?.details || []
  return jsxs('div', {
    'data-surface': 'balance',
    className: 'group flex items-baseline gap-3 border-t border-(--ui-stroke-secondary) py-2 text-xs',
    children: [
      jsx('span', { className: 'w-40 shrink-0 font-medium text-(--ui-text-secondary)', style: isHidden ? DIM_STYLE : undefined, children: provider.label }),
      jsx('span', { className: 'min-w-0 flex-1 text-(--ui-text-tertiary)', style: isHidden ? DIM_STYLE : undefined, children: details.join(' · ') }),
      jsx('span', { className: isHidden ? ACTION_CLASS_HIDDEN : ACTION_CLASS, children: jsx(HideButton, { provider, isHidden }) })
    ]
  })
}

function NoQuotaRow({ provider, isHidden }) {
  return jsxs('div', {
    className: 'group flex items-baseline gap-3 border-t border-(--ui-stroke-secondary) py-2 text-xs',
    children: [
      jsx('span', { className: 'w-40 shrink-0 font-medium text-(--ui-text-secondary)', style: isHidden ? DIM_STYLE : undefined, children: provider.label }),
      jsx('span', { className: 'min-w-0 flex-1 text-(--ui-text-quaternary)', style: isHidden ? DIM_STYLE : undefined, children: noQuotaReason(provider) }),
      jsx('span', { className: isHidden ? ACTION_CLASS_HIDDEN : ACTION_CLASS, children: jsx(HideButton, { provider, isHidden }) })
    ]
  })
}

function ProfilePicker({ profiles, value, onSelect }) {
  // Nothing to choose between with a single enabled profile.
  if (profiles.length < 2) return null
  return jsxs(Select, {
    value: value || undefined,
    onValueChange: onSelect,
    children: [
      jsx(SelectTrigger, {
        className: 'h-6 w-44 text-[0.6875rem]',
        'aria-label': 'Hermes profile',
        children: jsx(SelectValue, { placeholder: 'profile…' })
      }),
      jsx(SelectContent, {
        children: [
          // Only offered when there are two or more enabled profiles (picker hidden otherwise).
          jsx(SelectItem, { value: ALL_PROFILES, children: 'All profiles' }, ALL_PROFILES),
          ...profiles.map(row => jsx(SelectItem, { value: row.name, children: profileLabel(row) }, row.name))
        ]
      })
    ]
  })
}

function PageHeader({ profiles, profile, setProfile, isFetching, onRefresh, status, hiddenCount, showHidden, setShowHidden, criticalOnly, setCriticalOnly, customOrder, onResetOrder }) {
  return jsxs('div', {
    className: 'flex flex-wrap items-center gap-3',
    // Windows/Linux: Hermes draws the window buttons over the top-right corner of the page.
    style: { marginTop: 'calc(var(--window-native-top, 0px) + 0.25rem)' },
    children: [
      jsx('span', { className: 'text-[0.9375rem] font-semibold', children: 'Quota Deck' }),
      jsx('span', { className: 'text-xs text-(--ui-text-tertiary)', children: status || '' }),
      // One click back to S8 (SPEC S11): drawn only while this profile really
      // carries a custom order, and it drops only that profile's entry.
      customOrder
        ? jsx(Button, {
            variant: 'text',
            title: 'Return this profile to urgency order',
            onClick: () => {
              haptic('tap')
              onResetOrder()
            },
            children: 'Urgency order'
          })
        : null,
      jsx('span', { className: 'flex-1' }),
      // The filter sits beside Hidden: both narrow the page, the filter to what is
      // in trouble (SPEC S9). Off by default; only a press writes the preference.
      jsxs(Button, {
        variant: criticalOnly ? 'secondary' : 'ghost',
        title: criticalOnly ? 'Show every provider again' : 'Show only providers in trouble',
        'aria-pressed': criticalOnly,
        onClick: () => {
          haptic('tap')
          setCriticalOnly(!criticalOnly)
        },
        children: [jsx(Codicon, { name: 'warning' }), jsx('span', { children: 'Critical only' })]
      }),
      hiddenCount > 0
        ? jsxs(Button, {
            variant: 'ghost',
            title: showHidden ? 'Hide the hidden providers again' : `Show ${hiddenCount} hidden provider(s)`,
            onClick: () => {
              haptic('tap')
              setShowHidden(!showHidden)
            },
            children: [
              jsx(Codicon, { name: 'eye' }),
              jsx('span', { children: showHidden ? `Showing hidden ${hiddenCount}` : `Hidden ${hiddenCount}` })
            ]
          })
        : null,
      showHidden && hiddenCount > 0
        ? jsx(Button, {
            variant: 'text',
            onClick: () => {
              haptic('tap')
              unhideAll()
            },
            children: 'Unhide all'
          })
        : null,
      jsx(ProfilePicker, { profiles, value: profile, onSelect: setProfile }),
      jsxs(Button, {
        variant: 'secondary',
        onClick: () => {
          haptic('tap')
          onRefresh()
        },
        disabled: isFetching,
        children: [jsx(Codicon, { name: 'refresh' }), jsx('span', { children: isFetching ? 'Refreshing…' : 'Refresh' })]
      })
    ]
  })
}

function providerListNodes({ providers, hiddenIds, tz, showHidden, criticalOnly, setCriticalOnly, profileKey }) {
  // Urgency order is computed over the whole provider list, so the Hidden toggle
  // only decides visibility and never reorders what is left (SPEC S8). The user's
  // saved order (SPEC S11) is applied as a prefix over that same whole list, so
  // neither Hidden nor Critical only can rewrite it.
  const ordered = applySavedOrder(orderByUrgency(providers), profileKey)
  const visible = ordered.filter(provider => !hiddenIds.includes(provider.id))
  const hiddenProviders = ordered.filter(provider => hiddenIds.includes(provider.id))
  // Hidden providers keep their normal place (dimmed) while the toggle is on.
  const listed = showHidden ? ordered : visible
  // The Critical only filter narrows the grid; balance and no-quota rows are
  // hidden while it is on (SPEC S9).
  const shown = criticalOnly ? listed.filter(provider => isCritical(provider)) : listed
  const isHiddenId = provider => hiddenIds.includes(provider.id)
  const onSurface = surface => shown.filter(provider => surfaceOf(provider) === surface)
  // Quota and attention cards share one grid: a failing provider keeps its slot
  // instead of dropping out of the page (SPEC S2).
  const grid = shown.filter(provider => {
    const surface = surfaceOf(provider)
    return surface === 'quota' || surface === 'attention'
  })
  const balance = criticalOnly ? [] : onSurface('balance')
  const none = criticalOnly ? [] : onSurface('none')
  const sectionHeading = label =>
    jsx('div', {
      className: 'mb-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-(--ui-text-quaternary)',
      children: label
    })
  return [
    grid.length
      ? jsx('div', {
          className: 'grid gap-3',
          style: { gridTemplateColumns: 'repeat(auto-fill, minmax(min(340px, 100%), 1fr))' },
          children: grid.map(provider => {
            const isHidden = isHiddenId(provider)
            if (surfaceOf(provider) === 'attention') {
              return jsx(AttentionCard, { provider, isHidden, tz, profileKey, providers }, provider.id)
            }
            return jsx(ProviderCard, { provider, isHidden, tz, profileKey, providers }, provider.id)
          })
        }, 'tracked')
      : null,
    balance.length
      ? jsxs('div', {
          className: 'flex flex-col',
          children: [
            sectionHeading('Balance'),
            balance.map(provider =>
              jsx(BalanceRow, { provider, isHidden: isHiddenId(provider) }, provider.id)
            )
          ]
        }, 'balance')
      : null,
    none.length
      ? jsxs('div', {
          className: 'flex flex-col',
          children: [
            sectionHeading('No live quota'),
            none.map(provider =>
              jsx(NoQuotaRow, { provider, isHidden: isHiddenId(provider) }, provider.id)
            )
          ]
        }, 'untracked')
      : null,
    listed.length === 0
      ? jsx(EmptyState, {
          title: providers.length ? 'Every provider is hidden' : 'No providers to show',
          description: providers.length
            ? `Use "Hidden ${hiddenProviders.length}" above to bring them back.`
            : 'This profile has no provider credentials and no recent usage.'
        }, 'empty')
      : null,
    // Nothing critical is a real answer, not a blank page (SPEC S9): say so and
    // offer the way back to the full page.
    listed.length && criticalOnly && grid.length === 0
      ? jsx(EmptyState, {
          title: 'Nothing is below 30%.',
          description: 'No provider is in the orange band and no probe is failing.',
          children: jsx(Button, {
            variant: 'secondary',
            onClick: () => {
              haptic('tap')
              setCriticalOnly(false)
            },
            children: 'Show every provider'
          })
        }, 'critical-empty')
      : null
  ].filter(Boolean)
}

function SingleUsagePage({ selected, profiles, server, hiddenIds, showHidden, setShowHidden, criticalOnly, setCriticalOnly }) {
  const queryProfile = selected
  const { data, error, isFetching, refetch } = useUsage(queryProfile, REFRESH_PAGE_MS)
  const profileKey = usageKey(queryProfile)
  // A successful read is one sample per window in the runway ring (SPEC S10).
  // The 30 s guard inside makes a repeat render of the same payload harmless.
  if (data && !error) recordRunwaySamples(data, profileKey)
  const tz = data?.timezone || ''
  const shownProfile = selected || server?.name || data?.profile || ''
  const allProviders = data?.providers || []
  // `N tracked` counts every non-hidden tracked provider whether or not the
  // filter is on (SPEC S2/S9: the filter narrows the page, never the count).
  const trackedCount = allProviders.filter(provider => !hiddenIds.includes(provider.id) && isTracked(provider)).length
  // The single-profile view offers the same way back, in the page header
  // (SPEC S11). Reading the atom here also re-renders after a drag.
  const customOrder = hasCustomOrder(allProviders, profileKey)
  useValue($cardOrder)
  const updated = fmtClock(data?.generated_at, tz)
  const status = data
    ? [
        shownProfile,
        `${trackedCount} tracked`,
        updated ? `updated ${updated}` : null,
        error ? 'refresh failed' : null,
        criticalOnly ? 'critical only' : null
      ]
        .filter(Boolean)
        .join(' · ')
    : null
  const header = jsx(PageHeader, {
    profiles,
    profile: shownProfile,
    setProfile: selectFromPicker,
    isFetching,
    onRefresh: () => {
      markUsageRefresh(usageKey(queryProfile))
      refetch()
    },
    hiddenCount: hiddenIds.length,
    showHidden,
    setShowHidden,
    criticalOnly,
    setCriticalOnly,
    customOrder,
    onResetOrder: () => resetCardOrder(profileKey),
    status
  })

  // The header (profile picker + refresh) renders in EVERY state.
  if (error && !data) {
    return jsxs('div', {
      className: 'flex flex-col gap-3 p-4',
      children: [
        header,
        jsx(ErrorState, {
          title: 'Could not load usage',
          description: selected && server && selected !== server.name
            ? `Could not load quota data for "${selected}". If the plugin was just disabled there, re-enable it with \`hermes --profile ${selected} plugins enable quota-deck\`.`
            : 'Could not load quota data. Check that the Hermes backend is running, then retry.',
          children: jsxs('div', {
            className: 'flex items-center gap-2',
            children: [
              jsx(Button, { variant: 'secondary', onClick: () => refetch(), children: 'Retry' }),
              selected && server && selected !== server.name
                ? jsx(Button, { variant: 'secondary', onClick: () => selectProfile(''), children: `Back to ${server.name}` })
                : null
            ]
          })
        })
      ]
    })
  }
  if (!data) {
    return jsxs('div', {
      className: 'flex flex-col gap-3 p-4',
      children: [
        header,
        jsx(Skeleton, { className: 'h-6 w-48' }),
        jsx(Skeleton, { className: 'h-24 w-full' }),
        jsx(Skeleton, { className: 'h-24 w-full' })
      ]
    })
  }

  const providers = allProviders
  return jsxs(ScrollArea, {
    className: 'h-full',
    children: jsxs('div', {
      className: 'flex flex-col gap-4 p-4',
      children: [
        header,
        error && data
          ? jsx('div', {
              className: 'text-[0.6875rem] text-(--ui-text-quaternary)',
              children: `Showing the last good response — refresh failed.`
            })
          : null,
        // A backend started before this plugin version still serves the old
        // payload shape (no per-profile data) — say so instead of silently
        // rendering a page with no picker.
        data.profiles
          ? null
          : jsx('div', {
              className: 'text-[0.6875rem] text-(--ui-text-quaternary)',
              children: 'This backend is running an older copy of the plugin (no per-profile data), so the profile picker is hidden — quit and relaunch the Hermes desktop app to load the current backend.'
            }),
        ...providerListNodes({ providers, hiddenIds, tz, showHidden, criticalOnly, setCriticalOnly, profileKey }),
        jsx('div', {
          className: 'text-[0.6875rem] text-(--ui-text-quaternary)',
          children: '✕ hides a provider.'
        })
      ]
    })
  })
}

function ProfileUsagePane({ row, selected, hiddenIds, showHidden, refetchers, criticalOnly, setCriticalOnly }) {
  const queryProfile = profileQueryFor(row, selected)
  const { data, error, isFetching, refetch } = useUsage(queryProfile, REFRESH_PAGE_MS)
  // Each pane keeps its own profile's samples: two panes open on the same
  // provider id must never be averaged into one slope (SPEC S10).
  const profileKey = usageKey(queryProfile)
  if (data && !error) recordRunwaySamples(data, profileKey)
  useEffect(() => {
    refetchers.set(row.name, refetch)
    return () => {
      if (refetchers.get(row.name) === refetch) refetchers.delete(row.name)
    }
  }, [row.name, refetchers, refetch])

  const tz = data?.timezone || ''
  const allProviders = data?.providers || []
  const trackedCount = allProviders.filter(provider => !hiddenIds.includes(provider.id) && isTracked(provider)).length
  // Only a saved order that actually differs from S8 offers the way back
  // (SPEC S11); subscribing here also re-renders the pane after a drag.
  useValue($cardOrder)
  const customOrder = hasCustomOrder(allProviders, profileKey)
  const updated = fmtClock(data?.generated_at, tz)
  const name = profileLabel(row)
  const status = data
    ? [
        name,
        `${trackedCount} tracked`,
        updated ? `updated ${updated}` : null,
        error ? 'refresh failed' : isFetching ? 'refreshing…' : null,
        criticalOnly ? 'critical only' : null
      ]
        .filter(Boolean)
        .join(' · ')
    : [name, error ? 'could not load' : 'loading…'].join(' · ')

  const body = []
  if (error && !data) {
    body.push(jsx(ErrorState, {
      title: `Could not load ${row.name}`,
      description: row.is_server
        ? 'Could not load quota data. Check that the Hermes backend is running, then retry.'
        : `Could not load quota data for "${row.name}". If the plugin was just disabled there, re-enable it with \`hermes --profile ${row.name} plugins enable quota-deck\`.`,
      children: jsx(Button, { variant: 'secondary', onClick: () => refetch(), children: 'Retry' })
    }, 'error'))
  } else if (!data) {
    body.push(jsx(Skeleton, { className: 'h-6 w-48' }, 's1'))
    body.push(jsx(Skeleton, { className: 'h-24 w-full' }, 's2'))
  } else {
    if (error) {
      body.push(jsx('div', {
        className: 'text-[0.6875rem] text-(--ui-text-quaternary)',
        children: `Showing the last good response for ${row.name} — refresh failed.`
      }, 'stale'))
    }
    body.push(...providerListNodes({ providers: allProviders, hiddenIds, tz, showHidden, criticalOnly, setCriticalOnly, profileKey }))
  }

  return jsxs('section', {
    'data-profile': row.name,
    'aria-label': `${row.name} quota`,
    className: 'flex flex-col gap-3 rounded-[10px] border border-(--ui-stroke-secondary) p-3',
    style: { background: 'var(--ui-bg-card)' },
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-2 text-xs font-medium text-(--ui-text-tertiary)',
        children: [
          jsx('span', { children: status }),
          // This pane's own order, never the shared page order (SPEC S11): the
          // button drops only this profile's entry.
          customOrder
            ? jsx(Button, {
                variant: 'text',
                title: `Return ${row.name} to urgency order`,
                onClick: () => {
                  haptic('tap')
                  resetCardOrder(profileKey)
                },
                children: 'Urgency order'
              }, 'reset-order')
            : null
        ]
      }),
      ...body
    ]
  })
}

function AllProfilesPage({ profiles, selected, hiddenIds, showHidden, setShowHidden, criticalOnly, setCriticalOnly }) {
  const refetchers = new Map()
  const refreshAll = () => {
    for (const row of profiles) markUsageRefresh(usageKey(profileQueryFor(row, selected)))
    refetchers.forEach(refetch => refetch())
  }
  const header = jsx(PageHeader, {
    profiles,
    profile: ALL_PROFILES,
    setProfile: selectFromPicker,
    isFetching: false,
    onRefresh: refreshAll,
    hiddenCount: hiddenIds.length,
    showHidden,
    setShowHidden,
    criticalOnly,
    setCriticalOnly,
    // The filter lives in this shared header, so it announces itself here too.
    status: `All profiles · ${profiles.length} profiles${criticalOnly ? ' · critical only' : ''}`
  })
  return jsxs(ScrollArea, {
    className: 'h-full',
    children: jsxs('div', {
      className: 'flex flex-col gap-4 p-4',
      children: [
        header,
        ...profiles.map(row =>
          jsx(ProfileUsagePane, {
            row,
            selected,
            hiddenIds,
            showHidden,
            refetchers,
            criticalOnly,
            setCriticalOnly
          }, row.name)
        ),
        jsx('div', {
          className: 'text-[0.6875rem] text-(--ui-text-quaternary)',
          children: '✕ hides a provider.'
        })
      ]
    })
  })
}

function UsagePage() {
  const [showHidden, setShowHidden] = useState(false)
  const hiddenIds = useValue($hidden)
  const criticalOnly = useValue($criticalOnly)
  const { selected, enabled: profiles, server, allActive } = useProfileSelection()

  if (allActive) {
    return jsx(AllProfilesPage, {
      profiles,
      selected,
      hiddenIds,
      showHidden,
      setShowHidden,
      criticalOnly,
      setCriticalOnly: persistCriticalOnly
    })
  }
  return jsx(SingleUsagePage, {
    selected,
    profiles,
    server,
    hiddenIds,
    showHidden,
    setShowHidden,
    criticalOnly,
    setCriticalOnly: persistCriticalOnly
  })
}

export default {
  id: ID,
  name: 'Quota Deck',
  register(ctx) {
    rest = ctx.rest
    storage = ctx.storage
    try {
      const saved = storage?.get(HIDDEN_KEY, [])
      if (Array.isArray(saved)) $hidden.set(saved.filter(value => typeof value === 'string'))
    } catch {
      /* a malformed stored list must not block the plugin from loading */
    }
    try {
      // First run opens on All profiles; only an explicit single-profile choice
      // is remembered.
      if (storage?.get(VIEW_KEY, ALL_PROFILES) === 'single') $allProfiles.set(false)
    } catch {
      /* fall through to the All profiles default */
    }
    try {
      // Reading the filter preference never writes it: the default off state
      // leaves storage untouched (SPEC S9).
      if (storage?.get(CRITICAL_KEY, false) === true) $criticalOnly.set(true)
    } catch {
      /* fall through to the default (filter off) */
    }
    try {
      // The saved card order is read-only here: a profile with no entry keeps
      // S8's urgency order and nothing is written back (SPEC S11).
      const savedOrder = storage?.get(CARD_ORDER_KEY, {})
      if (savedOrder && typeof savedOrder === 'object' && !Array.isArray(savedOrder)) {
        const clean = {}
        for (const [key, list] of Object.entries(savedOrder)) {
          if (Array.isArray(list)) clean[key] = list.filter(value => typeof value === 'string')
        }
        $cardOrder.set(clean)
      }
    } catch {
      /* fall through to urgency order */
    }
    try {
      const savedProfile = storage?.get(PROFILE_KEY, '')
      if (typeof savedProfile === 'string' && savedProfile) {
        $profile.set(savedProfile)
      } else {
        // First run: default to the profile the app itself is on.
        const active = host.state.profile?.get?.()
        if (typeof active === 'string' && active) $profile.set(active)
      }
    } catch {
      /* fall through to the backend's own profile */
    }

    ctx.register({
      id: 'page',
      area: ROUTES_AREA,
      data: { path: ROUTE },
      render: () => jsx(UsagePage, {})
    })

    ctx.register({
      id: 'nav',
      area: SIDEBAR_NAV_AREA,
      data: { path: ROUTE, label: 'Quota Deck', codicon: 'graph' }
    })
  }
}
