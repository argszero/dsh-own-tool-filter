/**
 * The hiding rule as a value: what it removes, what it protects, and what it says
 * about the configuration it was given.
 *
 * These tests drive `ToolHider.decide()` directly — no cordis, no registry — so a
 * failure names the decision rather than a mount. `test/plugin.spec.mjs` then
 * proves the same decisions are what a live registry and a model step see.
 *
 * @module test/filter
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { RESERVED_RUN_CODE, ToolHider, normalizeConfig } from '../lib/index.js'

/** Definitions stand in for registry entries; the rule reads names only. */
const names = list => list.map(name => ({ name }))

/** The resolved settings plus the hider that reads them. */
function build(config) {
  return new ToolHider(normalizeConfig(config))
}

describe('normalizeConfig', () => {
  it('defaults to hiding, and protects run_code without being asked', () => {
    const settings = normalizeConfig({ hide: ['glob'] })
    assert.equal(settings.mode, 'hide')
    assert.deepEqual(settings.keep, [RESERVED_RUN_CODE])
    assert.equal(settings.report, true)
  })

  it('reads a misspelled mode as observe, not as hide', () => {
    // The one direction that costs nothing if the operator meant the other one:
    // numbers without the removal. An *absent* mode is not a misspelling, so it
    // keeps the documented default.
    assert.equal(normalizeConfig({ mode: 'hidee' }).mode, 'observe')
    assert.equal(normalizeConfig({}).mode, 'hide')
  })

  it('drops empty strings, which would otherwise match nothing and report forever', () => {
    const settings = normalizeConfig({ hide: ['glob', ''], hidePrefixes: ['', 'mcp__'] })
    assert.deepEqual(settings.hide, ['glob'])
    assert.deepEqual(settings.hidePrefixes, ['mcp__'])
  })
})

describe('ToolHider.decide', () => {
  it('hides the names the report could not hide', () => {
    const hider = build({ hide: ['glob', 'grep', 'todo_write', 'present', 'wait_agent', 'workflow', 'subagent_fork', 'create_goal'] })
    const { visible, removed } = hider.decide(names(['glob', 'bash', 'grep', 'todo_write', 'present', 'wait_agent', 'workflow', 'subagent_fork', 'create_goal']))
    assert.deepEqual(visible.map(entry => entry.name), ['bash'])
    assert.equal(removed.length, 8)
  })

  it('never hides run_code, whatever the configuration says', () => {
    const hider = build({ hide: ['run_code', 'glob'] })
    const { visible, removed } = hider.decide(names(['run_code', 'glob']))
    assert.deepEqual(visible.map(entry => entry.name), ['run_code'])
    assert.deepEqual(removed, ['glob'])
  })

  it('hides a whole generated family by prefix', () => {
    const hider = build({ hidePrefixes: ['mcp__github__'] })
    const { visible, removed } = hider.decide(names(['mcp__github__list', 'mcp__github__delete', 'mcp__gitlab__list']))
    assert.deepEqual(visible.map(entry => entry.name), ['mcp__gitlab__list'])
    assert.deepEqual(removed, ['mcp__github__list', 'mcp__github__delete'])
  })

  it('keeps a name that matches no rule, and the order of what stays', () => {
    const hider = build({ hide: ['glob'] })
    const { visible } = hider.decide(names(['bash', 'read', 'edit', 'write']))
    assert.deepEqual(visible.map(entry => entry.name), ['bash', 'read', 'edit', 'write'])
  })

  it('keeps a definition whose name is not a string instead of failing the step', () => {
    const hider = build({ hide: ['glob'] })
    const { visible } = hider.decide([{ name: 'glob' }, { name: undefined }, { name: 'bash' }])
    assert.equal(visible.length, 2, 'a malformed entry is kept: dropping it would hide a tool nobody named')
  })
})

describe('ToolHider.unmatched', () => {
  it('names the configured spellings nothing offered, which is what a typo looks like', () => {
    const hider = build({ hide: ['glob', 'glbo'] })
    assert.deepEqual(hider.unmatched(['glob', 'bash']), ['glbo'])
  })

  it('says nothing when every configured name exists', () => {
    const hider = build({ hide: ['glob'] })
    assert.deepEqual(hider.unmatched(['glob']), [])
  })
})
