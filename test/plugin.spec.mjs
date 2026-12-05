/**
 * The mounted plugin, measured through the registry's own projections.
 *
 * The case that motivated the plugin is first: a tool the agent's own scope
 * registered, which `ctx.tools.restrict()` refuses to name and `visible()`
 * merges back in after every restriction.
 *
 * @module test/plugin
 */

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

import { mount, hasSchemas, generation } from './harness.mjs'

/** @type {Array<() => Promise<void>>} */
const live = []
after(async () => {
  for (const dispose of live) await dispose()
})

/** Mount, register the given names, and hand the harness back with cleanup. */
async function withTools(config, own = [], global = []) {
  const harness = await mount(config)
  live.push(() => harness.dispose())
  for (const name of own) await harness.registerOwn(name)
  for (const name of global) await harness.registerGlobal(name)
  return harness
}

describe('the reported gap', () => {
  it("hides a tool the agent's own scope registered", async () => {
    const harness = await withTools({ hide: ['glob'] }, ['glob', 'bash'])
    assert.deepEqual(harness.names(), ['bash'])
  })

  it('leaves the hidden tool registered, so get() still resolves it', async () => {
    const harness = await withTools({ hide: ['glob'] }, ['glob'])
    assert.equal(harness.get('glob')?.name, 'glob')
  })

  it('hides it from the schema projection too, which is what the model reads', {
    // The `getAll` generation publishes no `schemas()`: its prompt assembly
    // projects the entries itself, so that line is covered by the list assertion
    // above rather than by a projection it does not have.
    skip: hasSchemas ? false : `${generation} publishes no schemas() projection`,
  }, async () => {
    const harness = await withTools({ hide: ['glob'] }, ['glob', 'bash'])
    assert.deepEqual(harness.schemaNames(), ['bash'])
  })
})

describe('an inherited tool', () => {
  it('is hidden by the same rule', async () => {
    const harness = await withTools({ hide: ['todo_write'] }, [], ['todo_write', 'read'])
    assert.deepEqual(harness.names(), ['read'])
  })
})

describe('prefix families', () => {
  it('hides one generated family and leaves the rest', async () => {
    const harness = await withTools({ hidePrefixes: ['mcp__github__'] }, [], ['mcp__github__list', 'mcp__gitlab__list', 'bash'])
    assert.deepEqual(harness.names(), ['mcp__gitlab__list', 'bash'])
  })
})

describe('observe', () => {
  it('removes nothing, which is the posture to mount first', async () => {
    const harness = await withTools({ mode: 'observe', hide: ['glob'] }, ['glob', 'bash'])
    assert.deepEqual(harness.names(), ['glob', 'bash'])
  })
})

describe('a name nothing registers', () => {
  it('is ignored rather than failing the step', async () => {
    const harness = await withTools({ hide: ['glbo', 'glob'] }, ['glob', 'bash'])
    assert.deepEqual(harness.names(), ['bash'])
  })
})

describe('unmounting', () => {
  it('restores the tool without a restart', async () => {
    const harness = await withTools({ hide: ['glob'] }, ['glob', 'bash'])
    assert.deepEqual(harness.names(), ['bash'])
    await harness.fiber.dispose()
    assert.deepEqual(harness.names(), ['glob', 'bash'])
  })
})
