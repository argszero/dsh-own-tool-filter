/**
 * A real cordis context with the real tools registry, and one real agent scope.
 *
 * Nothing here is a double: `SystemPrompt` and `ToolsService` are the shipped
 * classes, `createScope` is the shipped scope minter, and the assertions in
 * `plugin.spec.mjs` read the registry's own projection (`definitions`,
 * `schemas`, `get`) rather than anything this plugin counts for itself — a
 * plugin that reports its own work can be wrong about it in exactly the way the
 * reader cannot see.
 *
 * Two cordis details shape the code below. A context may only read a service as
 * a property when its own plugin declared `inject`, so every read goes through
 * `ctx.get('tools')`, which needs no declaration. And a registration belongs to
 * the context that made it, so the "own scope" tools are registered by a small
 * plugin mounted *inside* the agent scope — the same shape a real tool plugin
 * has — which keeps them scope-owned and disposed with the scope.
 *
 * @module test/harness
 */

import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolsService } from '@deepseek-ai/dsh-tools'

import * as plugin from '../lib/index.js'

/** One tool definition the registry accepts; the rule reads names only. */
export function tool(name) {
  return {
    name,
    description: `tool ${name}`,
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    execute: () => Promise.resolve('ok'),
  }
}

/** Register one tool from the context that should own it. */
async function registerIn(ctx, name) {
  await ctx.plugin({
    inject: ['tools'],
    apply(mounted) {
      mounted.tools.register(tool(name))
    },
  })
}

/**
 * Mount the prompt service, the registry and this plugin on one root context.
 * @param config - the plugin configuration under test.
 * @returns the context, an agent scope, and readers that ask the registry.
 */
export async function mount(config = {}) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  // The agent is the scope key: the registry resolves everything a model step
  // sees from the key the step runs under, and a plain object is what
  // `createScope` accepts as that identity.
  const agent = { id: 'agent-under-test' }
  const scope = createScope(ctx, agent)
  const fiber = await ctx.plugin(plugin.default, config)
  const registry = () => ctx.get('tools')
  return {
    ctx,
    agent,
    scope,
    fiber,
    /** Register where every scope inherits it. */
    registerGlobal: name => registerIn(ctx, name),
    /** Register on the agent's own scope — the case `restrict()` cannot reach. */
    registerOwn: name => registerIn(scope.ctx, name),
    /** The model-facing names the registry lists for a scope. */
    names(forAgent = agent) {
      return registry().definitions(forAgent).map(definition => definition.name)
    },
    /** The model-facing schemas the registry lists for a scope. */
    schemaNames(forAgent = agent) {
      return registry().schemas(forAgent).map(schema => schema.name)
    },
    /** Resolve one name as the scope sees it, filter or no filter. */
    get(name, forAgent = agent) {
      return registry().get(name, forAgent)
    },
    async dispose() {
      await fiber.dispose()
      await scope.dispose()
      await ctx.fiber.dispose()
    },
  }
}
