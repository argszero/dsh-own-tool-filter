/**
 * A real cordis context with the real tools registry, and one real agent scope —
 * on whichever registry generation this install carries.
 *
 * The two shipped generations differ in more than a method name, and a harness
 * that ignored that would test one line and claim two:
 *
 * - `0.2.2-rc.*` provides `ctx.tools` itself, resolving `definitions(scope)` from
 *   the registrations it holds, and needs the real `SystemPrompt`;
 * - `0.2.3-alpha.*` resolves through a **root registry** that a plugin installs
 *   with `setRoot()`, publishes `getAll(scope)`, and its `SystemPrompt` waits on
 *   a session-projection service this test does not mount — so the prompt
 *   service is stood in for here. That stand-in is the only double in the file:
 *   the registry, the scope and the root are the shipped ones, and every
 *   assertion reads the registry's own projection.
 *
 * @module test/harness
 */

import { createScope } from '@deepseek-ai/dsh-scope'
import { ToolsService } from '@deepseek-ai/dsh-tools'

import * as plugin from '../lib/index.js'

/** Which method this generation publishes the model-facing list under. */
export const generation = Object.hasOwn(ToolsService.prototype, 'getAll') ? 'getAll' : 'definitions'

/** Whether this generation offers the schema projection at all. */
export const hasSchemas = Object.hasOwn(ToolsService.prototype, 'schemas')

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

/** Boot the `getAll` generation: a prompt stand-in, the registry, and a native root. */
async function bootGetAll() {
  const [{ Context, Service }, native] = await Promise.all([
    import('@deepseek-ai/cordis'),
    import('@deepseek-ai/dsh-tool-registry-native'),
  ])
  /** The prompt surface this generation's registry actually calls. */
  class PromptStandIn extends Service {
    constructor(ctx) {
      super(ctx, 'systemPrompt')
    }

    tools() {
      return () => {}
    }

    section() {
      return () => {}
    }

    getSectionOrder() {
      return 0
    }

    getContextOrder() {
      return 0
    }
  }

  const ctx = new Context()
  await ctx.plugin(PromptStandIn)
  await ctx.plugin(ToolsService)
  await ctx.plugin({ name: native.name, inject: native.inject, apply: native.apply })
  return ctx
}

/** Boot the `definitions` generation: the real prompt service and the registry. */
async function bootDefinitions() {
  const [{ Context }, { SystemPrompt }] = await Promise.all([
    import('@deepseek-ai/cordis'),
    import('@deepseek-ai/dsh-system-prompt'),
  ])
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  return ctx
}

/**
 * Mount the registry and this plugin on one root context.
 * @param config - the plugin configuration under test.
 * @returns the context, an agent scope, and readers that ask the registry.
 */
export async function mount(config = {}) {
  const ctx = generation === 'getAll' ? await bootGetAll() : await bootDefinitions()
  // The agent is the scope key: the registry resolves everything a model step
  // sees from the key the step runs under, and a plain object is what
  // `createScope` accepts as that identity.
  const agent = { id: 'agent-under-test' }
  const scope = createScope(ctx, agent)
  const fiber = await ctx.plugin(plugin.default, config)
  const registry = () => ctx.get('tools')
  /** Read the model-facing list the way this generation publishes it. */
  const list = (forAgent, toolSet) => {
    const tools = registry()
    if (typeof tools.getAll === 'function') return tools.getAll(forAgent)
    return tools.definitions(forAgent, toolSet)
  }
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
      return list(forAgent).map(definition => definition.name)
    },
    /** The model-facing schemas the registry lists, on a generation that has them. */
    schemaNames(forAgent = agent) {
      const tools = registry()
      return tools.schemas(forAgent).map(schema => schema.name)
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
