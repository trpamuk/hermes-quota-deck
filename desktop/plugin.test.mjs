import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

// Exercise the registered page with SDK/React stubs, not provider credentials or
// the Python backend. These are rendering tests, not polling/lifecycle tests.
async function pageHarness(initialQuery, saved = {}, profilesQuery = { data: undefined }, options = {}) {
  let query = initialQuery
  let queryOptions = null
  const contributions = []
  const storageSets = []
  // `options.Date` injects a controllable clock (the runway tests need one);
  // otherwise the realm's real Date is used.
  const context = vm.createContext({ Date: options.Date || Date, Math, Number, String, encodeURIComponent })
  const source = readFileSync(new URL('./plugin.js', import.meta.url), 'utf8')
  const module = new vm.SourceTextModule(source, { context })
  const atom = initial => {
    let value = initial
    return { get: () => value, set: next => { value = next } }
  }
  const sdk = {
    atom,
    cn: (...values) => values.filter(Boolean).join(' '),
    haptic() {},
    host: { state: { profile: atom('default') }, navigate() {} },
    useQuery: options => {
      if (options.queryKey?.[1] === 'profiles') return profilesQuery
      queryOptions = options
      return query
    },
    useValue: value => value.get(),
    ROUTES_AREA: 'routes',
    SIDEBAR_NAV_AREA: 'sidebar.nav'
  }
  for (const name of ['Badge', 'Button', 'Codicon', 'EmptyState', 'ErrorState', 'ScrollArea', 'Select',
    'SelectContent', 'SelectItem', 'SelectTrigger', 'SelectValue', 'Separator', 'Skeleton']) {
    sdk[name] = name
  }
  const jsx = (type, props) => typeof type === 'function' ? type(props) : { type, props }
  const imports = {
    '@hermes/plugin-sdk': sdk,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: { useState: initial => [initial, () => {}], useEffect: fn => { fn() } }
  }
  await module.link(specifier => {
    assert.ok(Object.hasOwn(imports, specifier), `Unexpected import: ${specifier}`)
    const values = imports[specifier]
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value)
    }, { context })
  })
  await module.evaluate()
  module.namespace.default.register({
    register: contribution => contributions.push(contribution),
    rest: async () => { throw new Error('The rendering harness must not call a backend') },
    storage: {
      get: (key, fallback) => saved[key] ?? fallback,
      set: (key, value) => { storageSets.push([key, value]); saved[key] = value }
    }
  })
  const page = contributions.find(c => c.area === 'routes')
  assert.ok(page, 'Plugin must register the page')
  // The status-bar chip was retired on purpose: nothing may claim that area any more.
  assert.equal(contributions.some(c => c.area === 'statusBar.right'), false,
    'The retired status-bar chip must not be registered')
  return {
    renderPage: () => page.render(), queryOptions: () => queryOptions,
    setQuery: next => { query = next }, storageSets
  }
}

// Harness for the multi-pane "All profiles" view: every usage query is answered
// per profile key, and query keys are logged so tests can assert which profiles
// were actually read (and that disabled ones never were).
async function allProfilesHarness({ profiles = profileRows(), saved = {}, usage = {}, clock = null } = {}) {
  let profilesState = { data: { profiles } }
  const usageState = new Map(Object.entries(usage))
  const usageQueries = new Map()
  const queryLog = []
  const restCalls = []
  const contributions = []
  const storageSets = []
  const context = vm.createContext({ Date: clock ? clock.Date : Date, Math, Number, String, encodeURIComponent })
  const source = readFileSync(new URL('./plugin.js', import.meta.url), 'utf8')
  const module = new vm.SourceTextModule(source, { context })
  const atom = initial => {
    let value = initial
    return { get: () => value, set: next => { value = next } }
  }
  const sdk = {
    atom,
    cn: (...values) => values.filter(Boolean).join(' '),
    haptic() {},
    host: { state: { profile: atom('default') }, navigate() {} },
    useQuery: options => {
      if (options.queryKey?.[1] === 'profiles') return profilesState
      const key = options.queryKey[2]
      usageQueries.set(key, options)
      queryLog.push(key)
      const state = usageState.get(key) || { data: undefined, error: null, isFetching: false }
      return {
        data: state.data,
        error: state.error,
        isFetching: Boolean(state.isFetching),
        refetch: () => options.queryFn()
      }
    },
    useValue: value => value.get(),
    ROUTES_AREA: 'routes',
    SIDEBAR_NAV_AREA: 'sidebar.nav'
  }
  for (const name of ['Badge', 'Button', 'Codicon', 'EmptyState', 'ErrorState', 'ScrollArea', 'Select',
    'SelectContent', 'SelectItem', 'SelectTrigger', 'SelectValue', 'Separator', 'Skeleton']) {
    sdk[name] = name
  }
  const jsx = (type, props) => typeof type === 'function' ? type(props) : { type, props }
  const imports = {
    '@hermes/plugin-sdk': sdk,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: { useState: initial => [initial, () => {}], useEffect: fn => { fn() } }
  }
  await module.link(specifier => {
    assert.ok(Object.hasOwn(imports, specifier), `Unexpected import: ${specifier}`)
    const values = imports[specifier]
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value)
    }, { context })
  })
  await module.evaluate()
  module.namespace.default.register({
    register: contribution => contributions.push(contribution),
    rest: async path => { restCalls.push(path) },
    storage: {
      get: (key, fallback) => saved[key] ?? fallback,
      set: (key, value) => { storageSets.push([key, value]); saved[key] = value }
    }
  })
  const page = contributions.find(c => c.area === 'routes')
  assert.ok(page, 'Plugin must register the page')
  assert.equal(contributions.some(c => c.area === 'statusBar.right'), false,
    'The retired status-bar chip must not be registered')
  return {
    renderPage: () => page.render(),
    setProfiles: next => { profilesState = { data: { profiles: next } } },
    setUsage: (key, state) => { usageState.set(key, state) },
    queries: () => usageQueries,
    queryLog,
    restCalls,
    storageSets
  }
}

const provider = (id, remaining) => ({
  id, label: id === 'anthropic' ? 'Claude' : 'Codex',
  quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: remaining }] }
})
const payload = (...providers) => ({ providers })

const walk = (node, visit) => {
  if (Array.isArray(node)) return node.forEach(child => walk(child, visit))
  if (!node || typeof node !== 'object') return
  visit(node)
  walk(node.props?.children, visit)
}
const findAll = (tree, predicate) => { const found = []; walk(tree, n => predicate(n) && found.push(n)); return found }
const textOf = tree => { const parts = []; walk(tree, n => { const c = n.props?.children; if (typeof c === 'string') parts.push(c) }); return parts.join(' | ') }

const pageData = () => ({
  timezone: 'UTC', generated_at: '2030-01-15T08:48:00Z', profile: 'default', profiles: [{ name: 'default' }],
  providers: [
    { id: 'anthropic', label: 'Claude Code', quota: { available: true, plan: 'subscription', details: ['Extra usage: off'], windows: [
      { label: 'Current session', remaining_percent: 79, reset_at: '2030-01-15T12:50:00Z' },
      { label: 'Current week', remaining_percent: 0 }
    ] } },
    { id: 'deepseek', label: 'DeepSeek', quota: { available: true, windows: [], details: ['USD 5 balance'] } },
    { id: 'xai', label: 'xAI', quota: { available: false, windows: [], unavailable_reason: 'No public quota API.' } }
  ]
})

// ------------------------------------------------------------ single profile
// These tests pin the single-profile view, so they start from that view.

const single = (saved = {}) => ({ 'view-mode-v1': 'single', ...saved })

test('page: tracked provider is a card with a hero percent; providers without windows go to "No live quota"', async () => {
  const harness = await pageHarness({ data: pageData() }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  const text = textOf(tree)
  assert.match(text, /default · 1 tracked · updated 08:48/)
  assert.doesNotMatch(text, /probed|fetched|Status Bar/)
  const hero = findAll(tree, n => n.props?.style?.fontSize === 30)
  assert.equal(hero.length, 1)
  // SPEC S1: the card hero is the provider's WORST window (0%), never windows[0] (79%).
  assert.equal(hero[0].props.children, '0%')
  assert.equal(hero[0].props.style.color, 'var(--ui-red)')
  assert.match(text, /left · Current week/)
  assert.doesNotMatch(text, /left · Current session/)
  const bars = findAll(tree, n => n.props?.style?.width)
  assert.deepEqual(bars.map(n => [n.props.style.width, n.props.style.background]),
    [['79%', 'var(--ui-green)'], ['0%', 'var(--ui-red)']])
  const resets = findAll(tree, n => n.type === 'span' && n.props.title)
  assert.equal(resets.length, 1)
  assert.match(resets[0].props.title, /12:50\s?PM.*UTC/i)
  assert.match(resets[0].props.children, /^Resets in /)
  assert.ok(findAll(tree, n => n.type === 'details').length === 1)
  const heading = text.indexOf('No live quota')
  assert.ok(heading > text.indexOf('Claude Code'))
  assert.ok(text.indexOf('DeepSeek') > heading && text.indexOf('xAI') > heading)
  assert.match(text, /USD 5 balance/)
  assert.match(text, /No public quota API\./)
})

test('page: the retired status-bar chip leaves no pin button or pin hint behind', async () => {
  const harness = await pageHarness({ data: pageData() }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  // No control claims to choose a status-bar provider...
  assert.equal(findAll(tree, n => /status bar/i.test(String(n.props?.title || ''))).length, 0)
  assert.equal(findAll(tree, n => /status bar/i.test(String(n.props?.['aria-label'] || ''))).length, 0)
  // ...and the footer copy no longer advertises pinning.
  assert.doesNotMatch(textOf(tree), /pin a card|status-bar provider|Status bar follows/i)
  // Hiding a provider stays: that is a different feature and is still documented.
  assert.match(textOf(tree), /✕ hides a provider\./)
})

test('page: picker lists only profiles where the plugin is enabled', async () => {
  const harness = await pageHarness({ data: pageData() }, single(), { data: { profiles: profileRows() } })
  const picker = pickerOf(harness.renderPage())
  assert.equal(picker.length, 1)
  const items = findAll(picker[0], n => n.type === 'SelectItem')
  assert.deepEqual(items.map(n => n.props.value), ['__all__', 'default', 'work'])
  assert.equal(items[0].props.children, 'All profiles')
})

test('page: picker is hidden when only one profile is enabled', async () => {
  const rows = profileRows().filter(row => row.name !== 'work')
  const harness = await pageHarness({ data: pageData() }, single(), { data: { profiles: rows } })
  assert.equal(pickerOf(harness.renderPage()).length, 0)
})

test('a stored disabled profile falls back to the server profile and clears the stored value', async () => {
  const saved = single({ 'selected-profile-v1': 'coach' })
  const harness = await pageHarness({ data: pageData() }, saved, { data: { profiles: profileRows() } })
  harness.renderPage()
  assert.deepEqual(harness.storageSets.at(-1), ['selected-profile-v1', ''])
  assert.equal(harness.queryOptions().queryKey[2], 'server')
})

test('a stored enabled profile is kept', async () => {
  const saved = single({ 'selected-profile-v1': 'work' })
  const harness = await pageHarness({ data: pageData() }, saved, { data: { profiles: profileRows() } })
  harness.renderPage()
  assert.equal(harness.storageSets.length, 0)
  assert.equal(harness.queryOptions().queryKey[2], 'work')
})

test('a profile row without plugin_enabled (older backend) stays listed and the stored profile is kept', async () => {
  const rows = [{ name: 'default', is_default: true, is_server: true }, { name: 'work', is_server: false }]
  const saved = single({ 'selected-profile-v1': 'work' })
  const harness = await pageHarness({ data: pageData() }, saved, { data: { profiles: rows } })
  const picker = pickerOf(harness.renderPage())
  assert.equal(picker.length, 1)
  assert.deepEqual(findAll(picker[0], n => n.type === 'SelectItem').map(n => n.props.value), ['__all__', 'default', 'work'])
  assert.equal(harness.storageSets.length, 0)
  assert.equal(harness.queryOptions().queryKey[2], 'work')
})

test('error state for a non-server profile offers Back to the server profile', async () => {
  const saved = single({ 'selected-profile-v1': 'work' })
  const harness = await pageHarness({ data: undefined, error: new Error('404') }, saved, { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  const description = findAll(tree, n => n.type === 'ErrorState')[0].props.description
  assert.match(description, /hermes --profile work plugins enable quota-deck/)
  assert.doesNotMatch(description, /404/)
  assert.equal(pickerOf(tree).length, 1, 'picker stays populated in the error state')
  const back = findAll(tree, n => n.type === 'Button' && n.props.children === 'Back to default')
  assert.equal(back.length, 1)
  back[0].props.onClick()
  assert.deepEqual(harness.storageSets.at(-1), ['selected-profile-v1', ''])
})

test('error state for the server profile has no Back button', async () => {
  const harness = await pageHarness({ data: undefined, error: new Error('x') }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  assert.equal(findAll(tree, n => typeof n.props?.children === 'string' && n.props.children.startsWith('Back to')).length, 0)
})

test('page: reset time renders in the payload timezone', async () => {
  const win = { label: 'Weekly', remaining_percent: 50, reset_at: '2030-01-15T12:00:00Z' }
  const data = timezone => ({ timezone, providers: [{ id: 'anthropic', label: 'Claude', quota: { available: true, windows: [win] } }] })
  const tokyo = await pageHarness({ data: data('Asia/Tokyo') }, single(), { data: { profiles: profileRows() } })
  const resets = findAll(tokyo.renderPage(), n => n.type === 'span' && n.props.title)
  assert.equal(resets.length, 1)
  assert.match(resets[0].props.title, /09:00\s?pm.*(JST|GMT\+9|UTC\+9)/i)
  assert.doesNotMatch(resets[0].props.title, /IST/)
  for (const tz of ['', 'Not/AZone']) {
    const harness = await pageHarness({ data: data(tz) }, single(), { data: { profiles: profileRows() } })
    const spans = findAll(harness.renderPage(), n => n.type === 'span' && /Resets in /.test(String(n.props?.children || '')))
    assert.equal(spans.length, 1, 'an empty or invalid zone must not sink the page')
  }
})

// ------------------------------------------------------------ profiles

const profileRows = () => [
  { name: 'default', is_default: true, is_server: true, plugin_enabled: true },
  { name: 'work', is_server: false, plugin_enabled: true },
  { name: 'coach', is_server: false, plugin_enabled: false },
  { name: 'sparky', is_server: false, plugin_enabled: false }
]
const pickerOf = tree => findAll(tree, n => n.type === 'Select')

// ------------------------------------------------------------ all profiles

const paneData = (profile, remaining, providerId = 'anthropic') => ({
  timezone: 'UTC', generated_at: '2030-01-15T08:48:00Z', profile,
  providers: [{
    id: providerId,
    label: providerId === 'anthropic' ? 'Claude' : 'Codex',
    quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: remaining }] }
  }]
})
const profileSections = tree => findAll(tree, n => n.type === 'section' && n.props?.['data-profile'])

test('page: a fresh session opens on All profiles, and switching to one profile sticks', async () => {
  const harness = await allProfilesHarness({
    usage: {
      default: { data: paneData('default', 80, 'openai-codex') },
      work: { data: paneData('work', 25, 'anthropic') }
    }
  })
  const tree = harness.renderPage()
  // Default view: every enabled profile stacked, no click required.
  assert.match(textOf(tree), /All profiles · 2 profiles/)
  assert.deepEqual(profileSections(tree).map(section => section.props['data-profile']), ['default', 'work'])
  assert.equal(pickerOf(tree)[0].props.value, '__all__')
  assert.equal(harness.storageSets.length, 0, 'the default view must not write a preference')

  pickerOf(tree)[0].props.onValueChange('work')
  assert.deepEqual(harness.storageSets.slice(-2),
    [['view-mode-v1', 'single'], ['selected-profile-v1', 'work']])
  const back = harness.renderPage()
  assert.equal(profileSections(back).length, 0)
  assert.equal(pickerOf(back)[0].props.value, 'work')
  assert.match(textOf(back), /25%/)
})

test('page: a remembered single-profile choice reopens on that profile', async () => {
  const harness = await allProfilesHarness({
    saved: { 'view-mode-v1': 'single', 'selected-profile-v1': 'work' },
    usage: { work: { data: paneData('work', 25, 'anthropic') } }
  })
  const tree = harness.renderPage()
  assert.equal(profileSections(tree).length, 0)
  assert.equal(pickerOf(tree)[0].props.value, 'work')
  assert.match(textOf(tree), /25%/)
})

test('page: All profiles renders one pane per enabled profile, keeps the last single, and switches back', async () => {
  const saved = single({ 'selected-profile-v1': 'work' })
  const usage = {
    work: { data: paneData('work', 25, 'anthropic') },
    default: { data: paneData('default', 80, 'openai-codex') }
  }
  const harness = await allProfilesHarness({ saved, usage })
  const singleView = harness.renderPage()
  assert.equal(profileSections(singleView).length, 0)
  assert.equal(pickerOf(singleView)[0].props.value, 'work')
  assert.ok(harness.queries().has('work'))
  assert.ok(!harness.queries().has('default'))

  pickerOf(singleView)[0].props.onValueChange('__all__')
  assert.ok(!harness.storageSets.some(([key]) => key === 'selected-profile-v1'),
    'choosing All must not overwrite the stored single profile')

  const all = harness.renderPage()
  assert.match(textOf(all), /All profiles · 2 profiles/)
  const sections = profileSections(all)
  assert.deepEqual(sections.map(section => section.props['data-profile']), ['default', 'work'])
  assert.match(textOf(sections[0]), /80%/)
  assert.match(textOf(sections[0]), /Codex/)
  assert.match(textOf(sections[1]), /25%/)
  assert.match(textOf(sections[1]), /Claude/)
  assert.ok(harness.queries().has('default'))
  assert.equal(harness.queries().get('work').queryKey[2], 'work')
  assert.equal(pickerOf(all)[0].props.value, '__all__')

  pickerOf(all)[0].props.onValueChange('default')
  assert.deepEqual(harness.storageSets.at(-1), ['selected-profile-v1', 'default'])
  const back = harness.renderPage()
  assert.equal(profileSections(back).length, 0)
  assert.equal(pickerOf(back)[0].props.value, 'default')
  assert.match(textOf(back), /80%/)
  assert.match(textOf(back), /Codex/)
  assert.match(textOf(back), /left · Weekly/)
})

test('page: All profiles never queries disabled profiles and falls back when fewer than two are enabled', async () => {
  const saved = single({ 'selected-profile-v1': 'work' })
  const harness = await allProfilesHarness({
    saved,
    usage: {
      work: { data: paneData('work', 25, 'anthropic') },
      default: { data: paneData('default', 80, 'openai-codex') }
    }
  })
  pickerOf(harness.renderPage())[0].props.onValueChange('__all__')
  const all = harness.renderPage()
  assert.deepEqual(profileSections(all).map(section => section.props['data-profile']), ['default', 'work'])
  assert.ok(!harness.queries().has('coach'))
  assert.ok(!harness.queries().has('sparky'))

  harness.setProfiles([
    { name: 'default', is_default: true, is_server: true, plugin_enabled: true },
    { name: 'work', is_server: false, plugin_enabled: false },
    { name: 'coach', is_server: false, plugin_enabled: false },
    { name: 'sparky', is_server: false, plugin_enabled: false }
  ])
  const before = harness.queryLog.length
  const fallback = harness.renderPage()
  const fallbackKeys = harness.queryLog.slice(before)
  assert.equal(profileSections(fallback).length, 0, 'All view must close with fewer than two enabled profiles')
  assert.equal(pickerOf(fallback).length, 0)
  assert.deepEqual(fallbackKeys, ['server'])
  assert.ok(!harness.queries().has('coach'))
  assert.ok(!harness.queries().has('sparky'))
})

test('page: one failing profile pane leaves the other All pane usable and leaks no error text', async () => {
  const saved = single({ 'selected-profile-v1': 'work' })
  const harness = await allProfilesHarness({
    saved,
    usage: {
      default: { data: paneData('default', 80, 'openai-codex') },
      work: { error: new Error('provider-error-detail') }
    }
  })
  pickerOf(harness.renderPage())[0].props.onValueChange('__all__')
  const sections = profileSections(harness.renderPage())
  assert.deepEqual(sections.map(section => section.props['data-profile']), ['default', 'work'])
  const healthy = textOf(sections[0])
  assert.match(healthy, /80%/)
  assert.match(healthy, /Codex/)
  assert.doesNotMatch(healthy, /Could not load/)
  assert.equal(findAll(sections[0], n => n.type === 'ErrorState').length, 0)

  const failed = sections[1]
  const failedText = textOf(failed)
  assert.match(failedText, /work · could not load/)
  assert.doesNotMatch(failedText, /provider-error-detail/)
  const errorState = findAll(failed, n => n.type === 'ErrorState')
  assert.equal(errorState.length, 1)
  assert.equal(errorState[0].props.title, 'Could not load work')
  assert.match(errorState[0].props.description, /hermes --profile work plugins enable quota-deck/)
  assert.equal(findAll(failed, n => n.type === 'Button' && n.props.children === 'Retry').length, 1)
})

test('page: a failed refresh in one All pane keeps that pane stale while the other stays current', async () => {
  const saved = single({ 'selected-profile-v1': 'work' })
  const harness = await allProfilesHarness({
    saved,
    usage: {
      default: { data: paneData('default', 80, 'openai-codex') },
      work: { data: paneData('work', 25, 'anthropic'), error: new Error('offline') }
    }
  })
  pickerOf(harness.renderPage())[0].props.onValueChange('__all__')
  const sections = profileSections(harness.renderPage())
  const healthy = textOf(sections[0])
  assert.match(healthy, /80%/)
  assert.doesNotMatch(healthy, /refresh failed/)

  const stale = sections[1]
  const staleText = textOf(stale)
  assert.match(staleText, /work · 1 tracked · updated 08:48 · refresh failed/)
  assert.match(staleText, /Showing the last good response for work — refresh failed\./)
  assert.match(staleText, /25%/)
  assert.match(staleText, /Claude/)
  assert.equal(findAll(stale, n => n.type === 'ErrorState').length, 0)
})

test('page: Refresh in the All view refreshes every enabled profile once with its own flag', async () => {
  const saved = single({ 'selected-profile-v1': 'work' })
  const harness = await allProfilesHarness({
    saved,
    usage: {
      default: { data: paneData('default', 80, 'openai-codex') },
      work: { data: paneData('work', 25, 'anthropic') }
    }
  })
  pickerOf(harness.renderPage())[0].props.onValueChange('__all__')
  const refresh = findAll(harness.renderPage(), n =>
    n.type === 'Button' && Array.isArray(n.props.children) && n.props.children[1]?.props?.children === 'Refresh')
  assert.equal(refresh.length, 1)
  const flush = () => new Promise(resolve => setImmediate(resolve))
  refresh[0].props.onClick()
  await flush()
  assert.deepEqual(harness.restCalls.slice().sort(),
    ['/usage?profile=default&refresh=1', '/usage?profile=work&refresh=1'])
  refresh[0].props.onClick()
  await flush()
  assert.equal(harness.restCalls.length, 4)
  assert.deepEqual(harness.restCalls.slice(2).sort(),
    ['/usage?profile=default&refresh=1', '/usage?profile=work&refresh=1'])
})

test('shared QueryClient cache stays isolated from quota-watch on the same profile key', async () => {
  // Desktop plugins share ONE QueryClient mounted at app root, so queryKey[0]
  // MUST be scoped to this plugin's own ID ('quota-deck'). Refreshing Quota Deck
  // must update only its own entry and leave an existing quota-watch entry intact.
  const sharedCache = new Map([
    [JSON.stringify(['quota-watch', 'usage', 'server']), { data: paneData('default', 20, 'openai-codex') }],
    [JSON.stringify(['quota-deck', 'usage', 'server']), { data: paneData('default', 80, 'openai-codex') }]
  ])
  const seenKeys = []
  const contributions = []
  const context = vm.createContext({ Date, Math, Number, String, encodeURIComponent })
  const source = readFileSync(new URL('./plugin.js', import.meta.url), 'utf8')
  const module = new vm.SourceTextModule(source, { context })
  const atom = initial => {
    let value = initial
    return { get: () => value, set: next => { value = next } }
  }
  const sdk = {
    atom,
    cn: (...values) => values.filter(Boolean).join(' '),
    haptic() {},
    host: { state: { profile: atom('') }, navigate() {} },
    useQuery: options => {
      seenKeys.push(options.queryKey)
      if (options.queryKey?.[1] === 'profiles') {
        return { data: { profiles: [{ name: 'default', is_default: true, is_server: true, plugin_enabled: true }] } }
      }
      const cacheKey = JSON.stringify(options.queryKey)
      const entry = sharedCache.get(cacheKey) || { data: undefined }
      return {
        data: entry.data,
        error: null,
        isFetching: false,
        refetch: async () => {
          const fresh = await options.queryFn()
          sharedCache.set(cacheKey, { data: fresh })
          return fresh
        }
      }
    },
    useValue: value => value.get(),
    ROUTES_AREA: 'routes',
    SIDEBAR_NAV_AREA: 'sidebar.nav'
  }
  for (const name of ['Badge', 'Button', 'Codicon', 'EmptyState', 'ErrorState', 'ScrollArea', 'Select',
    'SelectContent', 'SelectItem', 'SelectTrigger', 'SelectValue', 'Separator', 'Skeleton']) {
    sdk[name] = name
  }
  const jsx = (type, props) => typeof type === 'function' ? type(props) : { type, props }
  const imports = {
    '@hermes/plugin-sdk': sdk,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: { useState: initial => [initial, () => {}], useEffect: fn => { fn() } }
  }
  await module.link(specifier => {
    assert.ok(Object.hasOwn(imports, specifier), `Unexpected import: ${specifier}`)
    const values = imports[specifier]
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value)
    }, { context })
  })
  await module.evaluate()
  module.namespace.default.register({
    register: contribution => contributions.push(contribution),
    rest: async path => {
      assert.equal(path, '/usage?refresh=1')
      return paneData('default', 85, 'openai-codex')
    },
    storage: { get: (_, fallback) => fallback, set() {} }
  })

  const page = contributions.find(c => c.area === 'routes')
  const first = textOf(page.render())
  assert.match(first, /80%/)

  const refresh = findAll(page.render(), node => node?.type === 'Button' && textOf(node).includes('Refresh'))
  assert.equal(refresh.length, 1)
  const flush = () => new Promise(resolve => setImmediate(resolve))
  refresh[0].props.onClick()
  await flush()

  // Every query registered by Quota Deck must carry queryKey[0] === 'quota-deck'.
  assert.ok(seenKeys.length >= 2)
  for (const qk of seenKeys) {
    assert.equal(qk[0], 'quota-deck')
    assert.notEqual(qk[0], 'quota-watch')
  }
  // Original quota-watch entry stayed at 20%; Quota Deck updated to 85%.
  assert.equal(
    sharedCache.get(JSON.stringify(['quota-watch', 'usage', 'server'])).data.providers[0].quota.windows[0].remaining_percent,
    20
  )
  assert.equal(
    sharedCache.get(JSON.stringify(['quota-deck', 'usage', 'server'])).data.providers[0].quota.windows[0].remaining_percent,
    85
  )
  assert.match(textOf(page.render()), /85%/)
})

// --------------------------------------------------- v1.1 S1/S2/S3 surfaces

test('S1: hero and label suffix read the provider\'s worst window', async () => {
  const antigravity = {
    id: 'antigravity-acp', label: 'Antigravity ACP', surface: 'quota',
    quota: { available: true, plan: 'Pro', windows: [
      { label: 'Gemini · 5h', remaining_percent: 30.36 },
      { label: 'Gemini · Weekly', remaining_percent: 28.82 },
      { label: 'Claude & GPT · 5h', remaining_percent: 100 },
      { label: 'Claude & GPT · Weekly', remaining_percent: 91 }
    ] }
  }
  const harness = await pageHarness({ data: payload(antigravity) }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  const text = textOf(tree)

  // Hero = lowest remaining_percent (28.82), not windows[0] (30.36) and not a sum.
  const hero = findAll(tree, n => n.props?.style?.fontSize === 30)
  assert.equal(hero.length, 1)
  assert.equal(hero[0].props.children, '28.82%')
  assert.equal(hero[0].props.style.color, 'var(--ui-orange)')
  assert.match(text, /left · Gemini · Weekly/)
  assert.doesNotMatch(text, /left · Gemini · 5h/)

  // Every window keeps its own bar: nothing is summed or averaged.
  const bars = findAll(tree, n => n.props?.style?.width)
  assert.deepEqual(bars.map(n => n.props.style.width), ['30%', '29%', '100%', '91%'])
})

test('S2: a failing provider stays tracked, renders inside the grid as an attention card, never under "No live quota"', async () => {
  const data = {
    timezone: 'UTC', generated_at: '2030-01-15T08:48:00Z', profile: 'default',
    providers: [
      { id: 'anthropic', label: 'Claude Code', surface: 'quota',
        quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: 42 }] } },
      { id: 'openai-codex', label: 'Codex', surface: 'attention',
        quota: { available: false, windows: [], details: [], unavailable_reason: 'HTTP 401' } }
    ]
  }
  const harness = await pageHarness({ data }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  const text = textOf(tree)

  // A failing provider must not shrink the tracked count.
  assert.match(text, /default · 2 tracked/)
  // It stays inside the one grid, next to the healthy card.
  const grid = findAll(tree, n => n.type === 'div' && n.props?.className === 'grid gap-3')
  assert.equal(grid.length, 1)
  // SPEC S8 made the grid urgency-ordered, so the attention card comes first.
  assert.deepEqual(
    findAll(grid[0], n => n.props?.['data-surface']).map(n => n.props['data-surface']),
    ['attention', 'quota']
  )
  const attention = findAll(tree, n => n.props?.['data-surface'] === 'attention')
  assert.equal(attention.length, 1)
  assert.equal(attention[0].props.style.borderColor, 'var(--ui-red)')
  assert.doesNotMatch(textOf(attention[0]), /SUPER-SECRET|Traceback|stderr/)
  // ...and it is never listed as having no live quota.
  assert.doesNotMatch(text, /No live quota/)
})

test('S2: a provider with a real balance renders as a numbers row with no percentage bar', async () => {
  const data = {
    timezone: 'UTC', generated_at: '2030-01-15T08:48:00Z', profile: 'default',
    providers: [
      { id: 'anthropic', label: 'Claude Code', surface: 'quota',
        quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: 55 }] } },
      { id: 'deepseek', label: 'DeepSeek', surface: 'balance',
        quota: { available: true, windows: [], details: ['USD 42.50 balance'] } }
    ]
  }
  const harness = await pageHarness({ data }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  const text = textOf(tree)

  // A balance is not a quota: it does not inflate "tracked" and is not a failure.
  assert.match(text, /1 tracked/)
  const rows = findAll(tree, n => n.props?.['data-surface'] === 'balance')
  assert.equal(rows.length, 1)
  assert.match(text, /Balance/)
  assert.match(textOf(rows[0]), /DeepSeek/)
  assert.match(textOf(rows[0]), /USD 42\.50 balance/)
  assert.doesNotMatch(textOf(rows[0]), /\d+%/)
  assert.equal(findAll(rows[0], n => n.props?.style?.width).length, 0, 'a balance row has no % bar')
  assert.doesNotMatch(text, /No live quota/)
})

test('S3: a backend without `surface` keeps the legacy derivation', async () => {
  const data = {
    timezone: 'UTC', generated_at: '2030-01-15T08:48:00Z', profile: 'default',
    providers: [
      { id: 'anthropic', label: 'Claude Code',
        quota: { available: true, windows: [
          { label: 'Current session', remaining_percent: 79 },
          { label: 'Current week', remaining_percent: 12 }
        ] } },
      { id: 'deepseek', label: 'DeepSeek', quota: { available: true, windows: [], details: ['USD 5 balance'] } },
      { id: 'custom', label: 'Custom endpoint', quota: { available: false, windows: [], unavailable_reason: 'No public quota API.' } }
    ]
  }
  const harness = await pageHarness({ data }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  const text = textOf(tree)

  // Legacy: a numeric window is still a card, and the hero is still the worst window...
  assert.match(text, /1 tracked/)
  const hero = findAll(tree, n => n.props?.style?.fontSize === 30)
  assert.equal(hero.length, 1)
  assert.equal(hero[0].props.children, '12%')
  assert.match(text, /left · Current week/)
  // ...everything else stays in the collapsible no-quota list, with no invented surface.
  assert.equal(findAll(tree, n => n.props?.['data-surface'] === 'balance').length, 0)
  assert.equal(findAll(tree, n => n.props?.['data-surface'] === 'attention').length, 0)
  assert.match(text, /No live quota/)
  assert.ok(text.indexOf('DeepSeek') > text.indexOf('No live quota'))
  assert.ok(text.indexOf('Custom endpoint') > text.indexOf('No live quota'))
  assert.match(text, /No public quota API\./)
})

// ------------------------------------------------- v1.5 S8 ordering + S9 filter

// One payload carrying every surface, so order and filter are judged together.
const mixedPayload = () => ({
  timezone: 'UTC', generated_at: '2030-01-15T08:48:00Z', profile: 'default',
  providers: [
    { id: 'healthy', label: 'Healthy', surface: 'quota',
      quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: 90 }] } },
    { id: 'depleted', label: 'Depleted', surface: 'quota',
      quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: 5 }] } },
    { id: 'boom', label: 'Boom', surface: 'attention',
      quota: { available: false, windows: [], unavailable_reason: 'HTTP 500' } },
    { id: 'credits', label: 'Credits', surface: 'balance',
      quota: { available: true, windows: [], details: ['USD 42.50 balance'] } },
    { id: 'custom', label: 'Custom', surface: 'none',
      quota: { available: false, windows: [], unavailable_reason: 'No public quota API.' } }
  ]
})

// ------------------------------------------------- v1.5 S10 runway

// A controllable clock for the vm context: `Date.now()` and `new Date()` follow
// it, while `new Date(iso)` still parses real timestamps (the plugin reads both).
const fakeClock = startIso => {
  let now = new Date(startIso).getTime()
  const Clock = class extends Date {
    constructor(...args) {
      if (args.length) super(...args)
      else super(now)
    }
    static now() { return now }
  }
  return {
    Date: Clock,
    set: iso => { now = new Date(iso).getTime() },
    advance: ms => { now += ms }
  }
}

const RUNWAY_CLASS = 'text-[0.6875rem] font-medium'
const runwayNodes = tree => findAll(tree, n => n.props?.className === RUNWAY_CLASS)
const runwayText = tree => runwayNodes(tree).map(n => n.props.children).join(' | ')

const T0 = '2030-01-15T08:00:00Z'
// The reset sits 4 h after the SECOND reading (T0 + 40 min), which is the point
// the spec's copy is measured from.
const RESET_AT = '2030-01-15T12:40:00Z'

const runwayPayload = (remaining, resetAt = RESET_AT, providerId = 'anthropic') => ({
  timezone: 'UTC', generated_at: T0, profile: 'default',
  providers: [{
    id: providerId, label: 'Claude', surface: 'quota',
    quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: remaining, reset_at: resetAt }] }
  }]
})

const gridOf = tree => findAll(tree, n => n.type === 'div' && n.props?.className === 'grid gap-3')
// Surfaces of the ONE grid, in render order — the balance strip and the no-quota
// list are outside it and are asserted through the page text.
const surfacesOf = tree => {
  const grid = gridOf(tree)
  return grid.length ? findAll(grid[0], n => n.props?.['data-surface']).map(n => n.props['data-surface']) : []
}
// Card order, read from the rendered cards themselves (the label is first text).
const cardOrder = tree => {
  const grid = gridOf(tree)
  // Array.from keeps the result in this realm: after a saved order (S11) the grid
  // children array is built inside the vm context, and deepStrictEqual compares
  // prototypes, not just contents.
  return grid.length ? Array.from(grid[0].props.children, card => textOf(card).split(' | ')[0]) : []
}
const heroes = tree => findAll(tree, n => n.props?.style?.fontSize === 30).map(n => n.props.children)
// The filter button is the only Button carrying an aria-pressed state.
const criticalToggle = tree =>
  findAll(tree, n => n.type === 'Button' && n.props?.['aria-pressed'] !== undefined)[0]

test('S8: the one grid renders in urgency order — attention cards, then the tightest window', async () => {
  const harness = await pageHarness({ data: mixedPayload() }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  assert.deepEqual(surfacesOf(tree), ['attention', 'quota', 'quota'])
  assert.deepEqual(cardOrder(tree), ['Boom', 'Depleted', 'Healthy'])
  assert.deepEqual(heroes(tree), ['5%', '90%'])
  // S8 leaves the balance strip and the no-quota list exactly where they were.
  assert.match(textOf(tree), /Balance/)
  assert.match(textOf(tree), /No live quota/)
})

test('S8: equal binding windows keep payload order (stable sort, never a shuffle)', async () => {
  const data = {
    timezone: 'UTC', generated_at: '2030-01-15T08:48:00Z', profile: 'default',
    providers: [
      { id: 'alpha', label: 'Alpha', surface: 'quota',
        quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: 42 }] } },
      { id: 'beta', label: 'Beta', surface: 'quota',
        quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: 42 }] } },
      { id: 'gamma', label: 'Gamma', surface: 'quota',
        quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: 7 }] } }
    ]
  }
  const harness = await pageHarness({ data }, single(), { data: { profiles: profileRows() } })
  assert.deepEqual(cardOrder(harness.renderPage()), ['Gamma', 'Alpha', 'Beta'])
})

test('S8: hiding a card leaves the remaining cards in the same relative order', async () => {
  const saved = single({ 'hidden-providers-v1': ['depleted'] })
  const harness = await pageHarness({ data: mixedPayload() }, saved, { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  assert.deepEqual(cardOrder(tree), ['Boom', 'Healthy'])
  assert.deepEqual(surfacesOf(tree), ['attention', 'quota'])
  assert.doesNotMatch(textOf(tree), /Depleted/)
})

test('S9: Critical only keeps the 5% card and the attention card, dropping 90%, balance and no-quota', async () => {
  const harness = await pageHarness({ data: mixedPayload() }, single(), { data: { profiles: profileRows() } })
  const toggle = criticalToggle(harness.renderPage())
  assert.equal(toggle.props['aria-pressed'], false, 'the filter is off unless the user asked')
  toggle.props.onClick()

  const tree = harness.renderPage()
  assert.deepEqual(surfacesOf(tree), ['attention', 'quota'])
  assert.deepEqual(cardOrder(tree), ['Boom', 'Depleted'])
  assert.deepEqual(heroes(tree), ['5%'])
  const text = textOf(tree)
  assert.doesNotMatch(text, /90%/)
  assert.doesNotMatch(text, /Healthy/)
  assert.doesNotMatch(text, /Balance/)
  assert.doesNotMatch(text, /No live quota/)
  assert.doesNotMatch(text, /USD 42\.50 balance/)
  // S2 holds under the filter: a failing provider still counts toward N tracked.
  assert.match(text, /default · 3 tracked · updated 08:48 · critical only/)
  assert.deepEqual(harness.storageSets.at(-1), ['critical-only-v1', true])
})

test('S9: turning the filter off restores every surface', async () => {
  const harness = await pageHarness({ data: mixedPayload() }, single(), { data: { profiles: profileRows() } })
  criticalToggle(harness.renderPage()).props.onClick()
  assert.equal(surfacesOf(harness.renderPage()).length, 2)

  criticalToggle(harness.renderPage()).props.onClick()
  const tree = harness.renderPage()
  // The grid comes back whole, and so do the two lists outside it.
  assert.deepEqual(surfacesOf(tree), ['attention', 'quota', 'quota'])
  assert.equal(findAll(tree, n => n.props?.['data-surface'] === 'balance').length, 1)
  assert.deepEqual(heroes(tree), ['5%', '90%'])
  const text = textOf(tree)
  assert.match(text, /Balance/)
  assert.match(text, /No live quota/)
  assert.match(text, /USD 42\.50 balance/)
  assert.match(text, /3 tracked/)
  assert.doesNotMatch(text, /critical only/)
  assert.deepEqual(harness.storageSets.at(-1), ['critical-only-v1', false])
})

test('S9: the default (filter off) render writes no preference at all', async () => {
  const harness = await pageHarness({ data: mixedPayload() }, single(), { data: { profiles: profileRows() } })
  harness.renderPage()
  harness.renderPage()
  assert.deepEqual(harness.storageSets, [])
  assert.deepEqual(harness.storageSets.filter(([key]) => key === 'critical-only-v1'), [])
})

test('S9: nothing critical is an empty state whose button restores the full page', async () => {
  const data = {
    timezone: 'UTC', generated_at: '2030-01-15T08:48:00Z', profile: 'default',
    providers: [
      { id: 'healthy', label: 'Healthy', surface: 'quota',
        quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: 90 }] } }
    ]
  }
  const harness = await pageHarness({ data }, single(), { data: { profiles: profileRows() } })
  criticalToggle(harness.renderPage()).props.onClick()

  const tree = harness.renderPage()
  const empty = findAll(tree, n => n.type === 'EmptyState')
  assert.equal(empty.length, 1)
  assert.equal(empty[0].props.title, 'Nothing is below 30%.')
  assert.equal(gridOf(tree).length, 0)
  assert.doesNotMatch(textOf(tree), /90%/)

  const restore = findAll(empty[0], n => n.type === 'Button')
  assert.equal(restore.length, 1)
  restore[0].props.onClick()

  const back = harness.renderPage()
  assert.equal(findAll(back, n => n.type === 'EmptyState').length, 0)
  assert.deepEqual(heroes(back), ['90%'])
  assert.deepEqual(harness.storageSets.at(-1), ['critical-only-v1', false])
})

// ---------------------------------------------------- v1.5 S10 runway line

const singleHarness = (clock, data) =>
  pageHarness({ data }, single(), { data: { profiles: profileRows() } }, { Date: clock.Date })

test('S10(a): two samples 40 min apart with a 6 pp drop render "out in … before it resets"', async () => {
  const clock = fakeClock(T0)
  const harness = await singleHarness(clock, runwayPayload(34.82))
  // First successful read: one sample, which is not yet evidence of a pace.
  assert.equal(runwayNodes(harness.renderPage()).length, 0)

  clock.set('2030-01-15T08:40:00Z')
  harness.setQuery({ data: runwayPayload(28.82) })
  const tree = harness.renderPage()
  const text = runwayText(tree)

  // 6 pp over 40 min = 0.15 pp/min, so 28.82 pp lasts 192 min; the reset is 4 h out.
  assert.equal(runwayNodes(tree).length, 1)
  assert.equal(text, 'Runway: out in 3h 12m — before it resets (in 4h)')
  // The hero keeps its own number: the runway never replaces it (SPEC S1).
  assert.deepEqual(heroes(tree), ['28.82%'])
  // Tone follows the same colour rules as the hero's window.
  assert.equal(runwayNodes(tree)[0].props.style.color, 'var(--ui-orange)')
})

test('S10(b): two samples only 3 min apart are not a long enough span — no line', async () => {
  const clock = fakeClock(T0)
  const harness = await singleHarness(clock, runwayPayload(34.82))
  harness.renderPage()

  clock.set('2030-01-15T08:03:00Z')
  harness.setQuery({ data: runwayPayload(28.82) })
  const tree = harness.renderPage()
  assert.equal(runwayNodes(tree).length, 0)
  assert.doesNotMatch(textOf(tree), /Runway/)
})

test('S10(c): a changed reset_at is a new window, so its single sample draws no line', async () => {
  const clock = fakeClock(T0)
  const harness = await singleHarness(clock, runwayPayload(34.82))
  harness.renderPage()

  // Same provider, same label, 6 pp lower — but the window reset in between.
  clock.set('2030-01-15T08:40:00Z')
  harness.setQuery({ data: runwayPayload(28.82, '2030-01-15T20:00:00Z') })
  const tree = harness.renderPage()
  assert.equal(runwayNodes(tree).length, 0)
  assert.doesNotMatch(textOf(tree), /Runway/)
})

test('S10(d): a window without reset_at never gets a runway line', async () => {
  const clock = fakeClock(T0)
  const noReset = remaining => ({
    timezone: 'UTC', generated_at: T0, profile: 'default',
    providers: [{
      id: 'anthropic', label: 'Claude', surface: 'quota',
      quota: { available: true, windows: [{ label: 'Weekly', remaining_percent: remaining }] }
    }]
  })
  const harness = await singleHarness(clock, noReset(34.82))
  harness.renderPage()

  clock.set('2030-01-15T08:40:00Z')
  harness.setQuery({ data: noReset(28.82) })
  const tree = harness.renderPage()
  assert.equal(runwayNodes(tree).length, 0)
  assert.doesNotMatch(textOf(tree), /Runway/)
})

test('S10(e): one render is one sample — no line and no empty placeholder row', async () => {
  const clock = fakeClock(T0)
  const harness = await singleHarness(clock, runwayPayload(28.82))
  const tree = harness.renderPage()
  harness.renderPage()

  assert.equal(runwayNodes(tree).length, 0)
  // Nothing is left behind in its place: no empty div, no "Runway" text at all.
  assert.doesNotMatch(textOf(tree), /Runway/)
  assert.equal(findAll(tree, n => n.type === 'div' && n.props?.children === '').length, 0)
  assert.deepEqual(heroes(tree), ['28.82%'])
})

test('S10: a slow drain reads "lasts until reset at this pace"', async () => {
  const clock = fakeClock(T0)
  const harness = await singleHarness(clock, runwayPayload(60))
  harness.renderPage()

  // 5 pp in 40 min = 0.125 pp/min, so 55 pp lasts ~7 h 20 m — past the 4 h reset.
  clock.set('2030-01-15T08:40:00Z')
  harness.setQuery({ data: runwayPayload(55) })
  const tree = harness.renderPage()
  assert.equal(runwayText(tree), 'Runway: lasts until reset at this pace')
  assert.equal(runwayNodes(tree)[0].props.style.color, 'var(--ui-green)')
})

test('S10: re-rendering the same payload inside 30 s adds no sample, so the pace cannot move', async () => {
  const clock = fakeClock(T0)
  const harness = await singleHarness(clock, runwayPayload(60))
  harness.renderPage()

  clock.set('2030-01-15T08:40:00Z')
  harness.setQuery({ data: runwayPayload(55) })
  assert.equal(runwayText(harness.renderPage()), 'Runway: lasts until reset at this pace')

  // 10 s later a wildly different number arrives: it is the same read re-rendered,
  // not a new sample — with it in the ring the line would claim "out in 4m".
  clock.set('2030-01-15T08:40:10Z')
  harness.setQuery({ data: runwayPayload(5) })
  const tree = harness.renderPage()
  // The pace is still the 60→55 slope (0.125 pp/min), so 5 pp lasts 40 min. Had
  // the 5 pp reading entered the ring as a sample, the slope would be 55 pp over
  // 40 min and the line would read "out in 4m".
  assert.equal(runwayText(tree), 'Runway: out in 40m — before it resets (in 4h)')
  assert.doesNotMatch(runwayText(tree), /out in 4m /)
  assert.equal(runwayNodes(tree).length, 1)

  // Once the 30 s guard has passed the same reading IS a sample, and the pace
  // follows it: 55 pp over 41 min.
  clock.set('2030-01-15T08:41:00Z')
  const after = harness.renderPage()
  assert.equal(runwayText(after), 'Runway: out in 4m — before it resets (in 3h 59m)')
})

// ------------------------------------------- v1.6 S11 cards are yours to arrange

// The drag/keyboard events are plain objects on purpose: the plugin must decide
// from the two provider ids alone, never from getBoundingClientRect or any other
// real-DOM API (SPEC S11). Values that come out of the vm realm are normalised
// through JSON before comparison, because deepStrictEqual compares prototypes.
const norm = value => JSON.parse(JSON.stringify(value))
const dragEvent = () => ({
  preventDefault() {},
  stopPropagation() {},
  dataTransfer: { effectAllowed: '', setData() {}, getData() { return '' } }
})
const keyEvent = key => ({ key, preventDefault() {}, stopPropagation() {} })
// The grid's own cards, in render order — the cards are the drop zones.
const cardNodes = tree => {
  const grid = gridOf(tree)
  return grid.length ? Array.from(findAll(grid[0], n => n.props?.['data-surface'])) : []
}
const handleByLabel = (tree, label) =>
  findAll(tree, n => n.type === 'button' && n.props?.['aria-label'] === `Reorder ${label}`)[0]
const allHandles = tree =>
  findAll(tree, n => n.type === 'button' && /^Reorder /.test(String(n.props?.['aria-label'] || '')))
const resetOrderButton = tree =>
  findAll(tree, n => n.type === 'Button' && n.props?.children === 'Urgency order')
const cardOrderWrites = harness => harness.storageSets.filter(([key]) => key === 'card-order-v1')
const lastOrderWrite = harness => norm(harness.storageSets.at(-1))

test('S11(a): with no saved order the grid is exactly S8 and the render writes no key', async () => {
  const harness = await pageHarness({ data: mixedPayload() }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  // Exactly S8's urgency order: attention first, then the tightest window.
  assert.deepEqual(cardOrder(tree), ['Boom', 'Depleted', 'Healthy'])
  assert.deepEqual(surfacesOf(tree), ['attention', 'quota', 'quota'])
  // A first render writes nothing at all — no order, no repair.
  assert.deepEqual(harness.storageSets, [])
  assert.deepEqual(cardOrderWrites(harness), [])

  // One handle per card, in card order, and the handle is the only draggable thing.
  const handles = allHandles(tree)
  assert.deepEqual(handles.map(n => n.props['aria-label']),
    ['Reorder Boom', 'Reorder Depleted', 'Reorder Healthy'])
  assert.deepEqual(handles.map(n => n.props.draggable), [true, true, true])
  assert.equal(findAll(tree, n => n.props?.draggable === true).length, 3)
  // The order IS urgency order, so there is no way back to offer.
  assert.equal(resetOrderButton(tree).length, 0)
})

test('S11(b): dropping the third card onto the first puts it in that position and persists it', async () => {
  const harness = await pageHarness({ data: mixedPayload() }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  const dragged = handleByLabel(tree, 'Healthy')
  assert.ok(dragged, 'the third card carries a handle')
  dragged.props.onDragStart(dragEvent())

  const target = cardNodes(tree)[0]
  assert.equal(textOf(target).split(' | ')[0], 'Boom')
  target.props.onDragOver(dragEvent())
  target.props.onDrop(dragEvent())

  const after = harness.renderPage()
  // The dragged card takes the target's position; nothing else moves.
  assert.deepEqual(cardOrder(after), ['Healthy', 'Boom', 'Depleted'])
  assert.deepEqual(surfacesOf(after), ['quota', 'attention', 'quota'])
  assert.deepEqual(lastOrderWrite(harness), ['card-order-v1', { default: ['healthy', 'boom', 'depleted'] }])
  // The saved order now differs from S8, so the way back is offered.
  assert.equal(resetOrderButton(after).length, 1)
})

test('S11(c): ArrowRight on a handle moves one position and persists, clamped at the ends', async () => {
  const harness = await pageHarness({ data: mixedPayload() }, single(), { data: { profiles: profileRows() } })
  const tree = harness.renderPage()

  handleByLabel(tree, 'Boom').props.onKeyDown(keyEvent('ArrowRight'))
  const moved = harness.renderPage()
  assert.deepEqual(cardOrder(moved), ['Depleted', 'Boom', 'Healthy'])
  // The keyboard path produces the SAME write a drop would.
  assert.deepEqual(lastOrderWrite(harness), ['card-order-v1', { default: ['depleted', 'boom', 'healthy'] }])

  // Clamped: the last card cannot move further right, and nothing is written.
  handleByLabel(moved, 'Healthy').props.onKeyDown(keyEvent('ArrowRight'))
  assert.equal(cardOrderWrites(harness).length, 1)
  assert.deepEqual(cardOrder(harness.renderPage()), ['Depleted', 'Boom', 'Healthy'])

  // ...and the other direction walks the same order back.
  handleByLabel(harness.renderPage(), 'Boom').props.onKeyDown(keyEvent('ArrowLeft'))
  assert.deepEqual(cardOrder(harness.renderPage()), ['Boom', 'Depleted', 'Healthy'])
  assert.deepEqual(lastOrderWrite(harness), ['card-order-v1', { default: ['boom', 'depleted', 'healthy'] }])
  // An unrelated key is not a move: no write, no reorder.
  handleByLabel(harness.renderPage(), 'Depleted').props.onKeyDown(keyEvent('ArrowUp'))
  assert.equal(cardOrderWrites(harness).length, 2)
})

test('S11(d): a saved order is honoured on a fresh mount with no interaction', async () => {
  const saved = single({ 'card-order-v1': { default: ['healthy', 'boom', 'depleted'] } })
  const harness = await pageHarness({ data: mixedPayload() }, saved, { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  assert.deepEqual(cardOrder(tree), ['Healthy', 'Boom', 'Depleted'])
  // Applying a saved order never rewrites storage.
  assert.deepEqual(harness.storageSets, [])
  assert.equal(resetOrderButton(tree).length, 1)
})

test('S11(e): a provider the saved list does not name appends after the saved ones, in urgency order', async () => {
  const saved = single({ 'card-order-v1': { default: ['healthy'] } })
  const harness = await pageHarness({ data: mixedPayload() }, saved, { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  // Healthy was arranged first; Boom and Depleted arrived later and follow in
  // urgency order at the end instead of disappearing.
  assert.deepEqual(cardOrder(tree), ['Healthy', 'Boom', 'Depleted'])
  assert.deepEqual(harness.storageSets, [])

  // An id the payload no longer carries is skipped, not repaired in place.
  const stale = single({ 'card-order-v1': { default: ['ghost', 'healthy'] } })
  const other = await pageHarness({ data: mixedPayload() }, stale, { data: { profiles: profileRows() } })
  assert.deepEqual(cardOrder(other.renderPage()), ['Healthy', 'Boom', 'Depleted'])
  assert.deepEqual(other.storageSets, [])
})

test('S11(f): two profiles keep independent orders', async () => {
  const harness = await allProfilesHarness({
    usage: { default: { data: mixedPayload() }, work: { data: mixedPayload() } }
  })
  const sections = profileSections(harness.renderPage())
  assert.deepEqual(sections.map(section => section.props['data-profile']), ['default', 'work'])
  assert.deepEqual(cardOrder(sections[0]), ['Boom', 'Depleted', 'Healthy'])
  assert.deepEqual(cardOrder(sections[1]), ['Boom', 'Depleted', 'Healthy'])

  // Arrange the default pane only.
  handleByLabel(sections[0], 'Healthy').props.onDragStart(dragEvent())
  cardNodes(sections[0])[0].props.onDrop(dragEvent())
  const after = harness.renderPage()
  const panes = profileSections(after)
  assert.deepEqual(cardOrder(panes[0]), ['Healthy', 'Boom', 'Depleted'])
  assert.deepEqual(cardOrder(panes[1]), ['Boom', 'Depleted', 'Healthy'], 'the other pane is untouched')
  assert.deepEqual(lastOrderWrite(harness), ['card-order-v1', { default: ['healthy', 'boom', 'depleted'] }])
  // Only the arranged pane offers the way back; the untouched one does not.
  assert.equal(resetOrderButton(panes[0]).length, 1)
  assert.equal(resetOrderButton(panes[1]).length, 0)

  // The second pane's own write adds its entry and leaves the first one intact.
  handleByLabel(panes[1], 'Healthy').props.onDragStart(dragEvent())
  cardNodes(panes[1])[0].props.onDrop(dragEvent())
  assert.deepEqual(lastOrderWrite(harness),
    ['card-order-v1', { default: ['healthy', 'boom', 'depleted'], work: ['healthy', 'boom', 'depleted'] }])
  const final = profileSections(harness.renderPage())
  assert.deepEqual(cardOrder(final[0]), ['Healthy', 'Boom', 'Depleted'])
  assert.deepEqual(cardOrder(final[1]), ['Healthy', 'Boom', 'Depleted'])
})

test('S11(g): Urgency order clears only that profile and the grid returns to S8; not drawn for urgency order', async () => {
  const saved = single({
    'card-order-v1': { default: ['healthy', 'boom', 'depleted'], work: ['depleted', 'boom', 'healthy'] }
  })
  const harness = await pageHarness({ data: mixedPayload() }, saved, { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  assert.deepEqual(cardOrder(tree), ['Healthy', 'Boom', 'Depleted'])
  const buttons = resetOrderButton(tree)
  assert.equal(buttons.length, 1)
  buttons[0].props.onClick()

  const after = harness.renderPage()
  assert.deepEqual(cardOrder(after), ['Boom', 'Depleted', 'Healthy'], 'back to S8 urgency order')
  // Only the shown profile's entry was dropped; the other profile kept its own.
  assert.deepEqual(lastOrderWrite(harness),
    ['card-order-v1', { work: ['depleted', 'boom', 'healthy'] }])
  assert.equal(resetOrderButton(after).length, 0)

  // An entry that already spells urgency order is not a custom order: no button.
  const urgencySaved = single({ 'card-order-v1': { default: ['boom', 'depleted', 'healthy'] } })
  const plain = await pageHarness({ data: mixedPayload() }, urgencySaved, { data: { profiles: profileRows() } })
  const plainTree = plain.renderPage()
  assert.deepEqual(cardOrder(plainTree), ['Boom', 'Depleted', 'Healthy'])
  assert.equal(resetOrderButton(plainTree).length, 0)
})

test('S11(h): hiding a card or turning Critical only on leaves the saved order untouched', async () => {
  const saved = single({ 'card-order-v1': { default: ['healthy', 'boom', 'depleted'] } })
  const harness = await pageHarness({ data: mixedPayload() }, saved, { data: { profiles: profileRows() } })
  const tree = harness.renderPage()
  assert.deepEqual(cardOrder(tree), ['Healthy', 'Boom', 'Depleted'])

  // The hide button keeps working next to the handle.
  const hide = findAll(tree, n => n.type === 'button' && n.props?.['aria-label'] === 'Hide Depleted')[0]
  assert.ok(hide, 'a card still hides from its own button, handle or not')
  hide.props.onClick()
  const hidden = harness.renderPage()
  assert.deepEqual(cardOrder(hidden), ['Healthy', 'Boom'])
  assert.deepEqual(norm(harness.storageSets.at(-1)), ['hidden-providers-v1', ['depleted']])

  // Critical only narrows visibility to what is in trouble, never the order.
  criticalToggle(hidden).props.onClick()
  const filtered = harness.renderPage()
  assert.deepEqual(cardOrder(filtered), ['Boom'])
  criticalToggle(filtered).props.onClick()
  // Turning the filter off restores the user's whole order untouched.
  assert.deepEqual(cardOrder(harness.renderPage()), ['Healthy', 'Boom'])
  assert.deepEqual(cardOrderWrites(harness), [])
})