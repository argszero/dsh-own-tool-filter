/**
 * Hide tools from the model, including the ones a session registered itself.
 *
 * ## The gap
 *
 * `ctx.tools.restrict()` is the neighbouring API, and it cannot reach a tool the
 * viewing scope registered on itself. Two places in
 * `packages/core/tools/src/index.ts` say so, and both are structural:
 *
 * - `restrict()` validates `allow` against `names(scope).restrictable`, which is
 *   built from the **inherited** layers only, so naming an own registration
 *   throws `tools.restrict() names unknown inherited tool "glob"`;
 * - `visible()` filters the inherited candidates and then merges the scope's own
 *   registrations back in unconditionally (`for (const [name, candidate] of
 *   own?.candidates(scope) ?? []) visible.set(name, candidate)`), so even a
 *   restriction that named them would be undone there.
 *
 * `packages/core/tools/src/contracts.ts` states the same intent in prose:
 * `ToolRestriction` is a "per-scope filter over inherited tools". The exemption
 * is deliberate — a delegated child keeps the tools it answers through — which
 * is why this plugin **hides** rather than rewrites the rule: it changes what
 * the model is shown, never what a scope is allowed to register.
 *
 * ## Where it attaches
 *
 * The registry publishes the model-facing list under one method name, and that
 * name changed between the two shipped generations, so the shadow covers both:
 *
 * - `getAll(scope)` — `0.2.3-alpha.*`, where the step capture reads it
 *   (`packages/core/tools/src/step.ts:31`, `ToolStep.capture`) and the prompt
 *   assembly reads it through the constructor's `ctx.systemPrompt.tools(...)`;
 * - `definitions(scope, toolSet)` — `0.2.2-rc.*`, where `getAll` does not exist,
 *   `schemas()` delegates to it, and the executor describes itself from it.
 *
 * Both are service instance methods, and the traceable view other callers hold
 * forwards its reads to that instance (`ctx.get('tools')[Symbol.for('cordis.original')]`).
 * A write to the **instance** is therefore seen by every reader, while a write to
 * the view would be visible only to the writer. The shadow goes on the instance,
 * never on the prototype: a prototype belongs to whichever copy of the package
 * happened to be imported.
 *
 * ## What hiding means
 *
 * `packages/core/tools/README.md` states it exactly: a step declares the entries
 * its `getAll` returned, and "its batch and program calls execute only those
 * exact definitions". A call to a tool a restriction withholds "runs policy and
 * then fails at dispatch". So on the `getAll` generation a hidden tool is not
 * merely invisible — it is not callable in that step either. On the `definitions`
 * generation the model-facing list is filtered too; the step's admitted set is
 * resolved from registrations, so a hidden tool stays *admissible* if a caller
 * passes that set by hand, but nothing in a normal step offers its name.
 *
 * The tool stays registered and stays visible to `get(name)`, so unmounting the
 * plugin restores it without a restart.
 *
 * ## What it deliberately does not do
 *
 * It never unregisters anything, never edits a session, and never changes what a
 * scope may register. A hidden name that nothing offers is a typo, not an error:
 * it is reported once and ignored, because a deployment's tool surface changes
 * between harness versions and a plugin that fails the whole turn over that is
 * worse than the drift it reports.
 *
 * @module @argszero/dsh-own-tool-filter
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** What the plugin does with the names it was given. */
export type FilterMode =
  /** Remove matching tools from every list a step may declare. */
  | 'hide'
  /**
   * Leave every tool in place and count what `hide` would have removed — the
   * posture to mount first, because it answers "how much of *this* deployment's
   * tool surface would go away?" with that deployment's own numbers.
   */
  | 'observe'
  /** Mount nothing at all: no shadow, no service. */
  | 'off'

/** The configuration a loader entry may pass. Every field is optional. */
export interface Config {
  /** What to do with a matching tool; see {@link FilterMode}. Default `'hide'`. */
  mode?: FilterMode
  /**
   * Tool names to hide, written as the model sees them.
   *
   * Matching is exact, because a tool's name is its identity: a prefix rule that
   * also matched by accident would hide tools the deployment never named. Use
   * {@link Config.hidePrefixes} for the families whose names are generated.
   */
  hide?: readonly string[]
  /**
   * Name prefixes to hide, for the tool families whose names are not known in
   * advance — `mcp__` for every MCP tool, `mcp__github__` for one server.
   */
  hidePrefixes?: readonly string[]
  /**
   * Names that are never hidden, whatever else matches. Defaults to `run_code`,
   * which the core refuses to restrict as well
   * (`tools.restrict() cannot name reserved PTC program entry`): a program entry
   * that disappears takes every PTC call with it.
   */
  keep?: readonly string[]
  /** Whether the mount, the removals and the unmount are logged. Default true. */
  report?: boolean
}

/** The resolved configuration: every field carries its default. */
export interface Settings {
  readonly mode: FilterMode
  readonly hide: readonly string[]
  readonly hidePrefixes: readonly string[]
  readonly keep: readonly string[]
  readonly report: boolean
}

/** The core name this plugin refuses to hide, for the reason stated above. */
export const RESERVED_RUN_CODE = 'run_code'

/**
 * The registry methods that publish the model-facing list, in the order the two
 * shipped generations name them. A generation that has neither is unknown and is
 * reported rather than silently unfiltered.
 */
export const LIST_METHODS = ['getAll', 'definitions'] as const

/** How many hidden names one log line may enumerate before it summarizes. */
const REPORT_LIMIT = 12

/**
 * Resolve a loader entry's configuration.
 *
 * A misspelled `mode` falls back to `'observe'` rather than `'hide'`: a
 * deployment that typed its intent wrong gets the numbers, not the removal.
 * @param config - what the entry passed.
 * @returns the settings every other function reads.
 */
export function normalizeConfig(config: Config = {}): Settings {
  const mode = config.mode
  return {
    // Absent means `hide`, which is what the field documents; a *spelling* that
    // is not one of the three means the operator mistyped their intent, and that
    // falls back to `observe` so the mistake costs numbers rather than tools.
    mode: mode === undefined ? 'hide' : mode === 'hide' || mode === 'observe' || mode === 'off' ? mode : 'observe',
    hide: [...new Set(config.hide ?? [])].filter(name => name !== ''),
    hidePrefixes: [...new Set(config.hidePrefixes ?? [])].filter(prefix => prefix !== ''),
    keep: [...new Set([RESERVED_RUN_CODE, ...config.keep ?? []])],
    report: config.report ?? true,
  }
}

/** What one decision produced, so a caller can log it without re-deciding. */
export interface Decision {
  /** The definitions that stay visible. */
  readonly visible: readonly ToolDefinition[]
  /** The names this call removed. */
  readonly removed: readonly string[]
}

/**
 * The hiding rule as a value: no cordis, no registry, one list in and one list
 * out. `test/filter.spec.mjs` drives this directly, so a failure names the
 * decision rather than a mount.
 */
export class ToolHider {
  readonly #settings: Settings

  constructor(settings: Settings) {
    this.#settings = settings
  }

  /**
   * Decide what stays visible.
   *
   * Fails open in the only way that matters here: a decision that throws would
   * take the whole step's tool list with it, so a malformed definition is kept
   * rather than removed, and the list is returned unchanged when nothing
   * matches.
   * @param definitions - what the registry returned for one scope.
   * @returns the visible subset and the removed names.
   */
  decide(definitions: readonly ToolDefinition[]): Decision {
    const keep = new Set(this.#settings.keep)
    const hide = new Set(this.#settings.hide)
    const prefixes = this.#settings.hidePrefixes
    const visible: ToolDefinition[] = []
    const removed: string[] = []
    for (const definition of definitions) {
      const name = typeof definition?.name === 'string' ? definition.name : undefined
      if (name === undefined || keep.has(name)) {
        visible.push(definition)
        continue
      }
      const byName = hide.has(name)
      const byPrefix = !byName && prefixes.some(prefix => name.startsWith(prefix))
      if (byName || byPrefix) removed.push(name)
      else visible.push(definition)
    }
    return { visible, removed }
  }

  /**
   * Report names the deployment configured that nothing offered.
   *
   * This is the half a silent filter gets wrong: a `hide: ['glbo']` typo looks
   * exactly like a tool that was already absent, and both look like success.
   * @param offered - every name the registry listed for the scope.
   * @returns the configured exact names nothing offered.
   */
  unmatched(offered: readonly string[]): readonly string[] {
    const present = new Set(offered)
    return this.#settings.hide.filter(name => !present.has(name))
  }
}

/** One line naming what was removed, capped so a wide list stays readable. */
function summarize(removed: readonly string[]): string {
  if (removed.length <= REPORT_LIMIT) return removed.join(', ')
  return `${removed.slice(0, REPORT_LIMIT).join(', ')}, … (${removed.length} total)`
}

/** A registry method that returns the model-facing definitions. */
type ListMethod = (...args: unknown[]) => readonly ToolDefinition[]

/** The tools service, as much of it as this plugin reads and replaces. */
type ToolsRuntime = Record<string, unknown>

/**
 * The key the vendored traceable proxy stores its target under
 * (`vendor/cordis/src/utils.ts`: `original: Symbol.for('cordis.original')`).
 *
 * Read through `Reflect`: it is a foreign object's private protocol, and a
 * `[key: symbol]` index signature would claim a type this plugin cannot verify.
 */
const ORIGINAL = Symbol.for('cordis.original')

/** Cordis services this plugin reads. Declared, because an undeclared read throws. */
export const inject = ['tools']

export const name = 'own-tool-filter'

/** One installed shadow, kept so unmounting restores exactly what was there. */
interface Installed {
  /** The method name this shadow replaced. */
  readonly method: string
  /** Whether the instance already owned this property before the shadow. */
  readonly own: boolean
  /** The function the chained shadow calls. */
  readonly original: ListMethod
}

/**
 * Install the shadow for as long as this plugin is mounted.
 *
 * @param ctx - the plugin context; `tools` must be available (see {@link inject}).
 * @param config - what the loader entry passed.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const settings = normalizeConfig(config)
  if (settings.mode === 'off') return
  const hider = new ToolHider(settings)
  ctx.effect(() => {
    const view = ctx.get('tools') as unknown as ToolsRuntime | undefined
    if (view === undefined) {
      // `inject` should have held the plugin until the service exists; reaching
      // here means it did not, and a plugin that cannot be installed must say so
      // rather than report a filter it never installed.
      ctx.logger.warn('own-tool-filter: the tools service is not available; no tool was hidden')
      return () => {}
    }
    // The traceable view forwards reads to the instance behind it, and the
    // readers this plugin exists for reach the registry by name lookup at call
    // time (`ctx.tools.getAll(agent)`), so the shadow belongs on the instance.
    const underlying = (Reflect.get(view, ORIGINAL) as ToolsRuntime | undefined) ?? view
    const filter = (all: readonly ToolDefinition[]): readonly ToolDefinition[] => {
      const { visible, removed } = hider.decide(all)
      const unmatched = hider.unmatched(all.map(definition => definition.name))
      if (settings.mode === 'observe') {
        if (removed.length > 0) ctx.logger.info(`own-tool-filter: observe — would hide ${removed.length} tool(s): ${summarize(removed)}`)
        return all
      }
      if (removed.length > 0) ctx.logger.info(`own-tool-filter: hid ${removed.length} tool(s): ${summarize(removed)}`)
      if (unmatched.length > 0 && settings.report) {
        ctx.logger.warn(`own-tool-filter: configured to hide ${unmatched.length} name(s) nothing registers: ${summarize(unmatched)}`)
      }
      return visible
    }
    const installed: Installed[] = []
    for (const method of LIST_METHODS) {
      const original = underlying[method]
      if (typeof original !== 'function') continue
      const own = Object.hasOwn(underlying, method)
      try {
        Reflect.set(underlying, method, function (this: ToolsRuntime, ...args: unknown[]) {
          // Chain rather than replace: another plugin may already have shadowed
          // this method, and calling the captured function keeps both wrappers.
          return filter((original as ListMethod).apply(this, args))
        })
        installed.push({ method, own, original: original as ListMethod })
      } catch (error: unknown) {
        ctx.logger.warn(`own-tool-filter: could not shadow tools.${method} (${String(error)}); it stays unfiltered`)
      }
    }
    if (installed.length === 0) {
      // An unknown generation. Saying so is the point: a filter that installed
      // nothing and reported success is the failure this plugin exists to avoid.
      ctx.logger.warn('own-tool-filter: this tools service exposes neither getAll nor definitions; no tool was hidden')
    } else if (settings.report) {
      const named = [...settings.hide, ...settings.hidePrefixes.map(prefix => `${prefix}*`)]
      ctx.logger.info(`own-tool-filter: hiding ${named.length} name(s) from the model's tool list (${named.length === 0 ? 'nothing configured' : summarize(named)}) via ${installed.map(entry => entry.method).join(', ')}`)
    }
    return () => {
      for (const entry of installed) {
        // Restore exactly what was there: a sibling's own shadow if one existed,
        // and the plain method if this plugin created the property.
        if (entry.own) Reflect.set(underlying, entry.method, entry.original)
        else Reflect.deleteProperty(underlying, entry.method)
      }
    }
  })
}

export default { name, inject, apply }
