import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

// Exercise the registered page with SDK/React stubs, not provider credentials or
// the Python backend. These are rendering tests, not polling/lifecycle tests.
async function pageHarness(initialQuery, saved = {}, profilesQuery = { data: undefined }) {
  let query = initialQuery
  let queryOptions = null
  const contributions = []
  const storageSets = []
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
async function allProfilesHarness({ profiles = profileRows(), saved = {}, usage = {} } = {}) {
  let profilesState = { data: { profiles } }
  const usageState = new Map(Object.entries(usage))
  const usageQueries = new Map()
  const queryLog = []
  const restCalls = []
  const contributions = []
  const storageSets = []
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
  assert.deepEqual(
    findAll(grid[0], n => n.props?.['data-surface']).map(n => n.props['data-surface']),
    ['quota', 'attention']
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
