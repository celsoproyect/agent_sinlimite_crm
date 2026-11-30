import { describe, it, expect } from 'vitest'

import { addonRequestText, normalizeAddon, parseAddonInput, sortAddons } from './addons'

describe('parseAddonInput', () => {
  it('cleans the form', () => {
    const r = parseAddonInput({
      name: ' Restaurante ',
      description: ' Mesas ',
      modules: ['restaurant', 'waitlist', 'nope', 'restaurant'],
      price: '29.999',
      currency: 'usd',
      is_sector: true,
      show_on_website: false,
      sort_order: 2,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value).toMatchObject({
      name: 'Restaurante',
      description: 'Mesas',
      modules: ['restaurant', 'waitlist'],
      price: 30,
      currency: 'USD',
      is_sector: true,
      is_active: true,
      show_on_website: false,
      sort_order: 2,
    })
  })

  it('needs a name and at least one module', () => {
    expect(parseAddonInput({ modules: ['events'] }).ok).toBe(false)
    expect(parseAddonInput({ name: 'X', modules: [] }).ok).toBe(false)
  })

  it('refuses a negative price', () => {
    expect(parseAddonInput({ name: 'X', modules: ['events'], price: -1 }).ok).toBe(false)
  })
})

describe('addon helpers', () => {
  it('normalizes a row and sorts by order, then price', () => {
    const a = normalizeAddon({ id: 'a', name: 'B', modules: ['events', 'x'], price: '29', sort_order: 1 })
    expect(a).toMatchObject({ modules: ['events'], price: 29, currency: 'USD', is_active: true })
    const b = normalizeAddon({ id: 'b', name: 'A', modules: ['clinic'], price: 10, sort_order: 1 })
    expect(sortAddons([a, b]).map((x) => x.id)).toEqual(['b', 'a'])
  })

  it('writes the request message', () => {
    expect(addonRequestText('Mi Negocio', 'Eventos')).toContain('Eventos')
    expect(addonRequestText('Mi Negocio', 'Eventos')).toContain('Mi Negocio')
  })
})
