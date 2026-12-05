# dsh-own-tool-filter

Hide tools from the model — **including the tools a session registered on itself**, which `ctx.tools.restrict()` cannot touch.

Reported as [discussion #14929](https://github.com/deepseek-ai/deepseek-harness/discussions/14929).

## The gap this closes

`ctx.tools.restrict()` filters **inherited** tools. Its own contract says so
(`packages/core/tools/src/contracts.ts`: *"Per-scope filter over inherited
tools … Restrictions intersect and do not affect the restricting scope's own
contributions"*), and two places in the registry make that structural:

- `restrict()` validates `allow` against the names the inherited layers offer, so
  naming a tool the viewing scope registered itself throws
  `tools.restrict() names unknown inherited tool "glob"`;
- the private view builder filters the inherited candidates and then merges the
  scope's own registrations back in unconditionally, so even a restriction that
  named them would be undone there.

A per-session tool panel can therefore switch off only what the session
inherited. Tools registered on the agent's scope — a preset's `glob`, `grep`,
`todo_write`, `present`, `wait_agent`, `workflow`, `subagent_fork`,
`create_goal`, an MCP family — stay in the model's tool list no matter what the
panel says.

This plugin hides them by name, without changing what a scope is allowed to
register.

## How it works

The registry publishes the model-facing list under one method name, and that
name differs between the two shipped generations. The plugin shadows **both**, on
the service *instance* (never the prototype: a prototype belongs to whichever
copy of the package was imported):

| registry line | method that publishes the list | who reads it |
|---|---|---|
| `0.2.3-alpha.*` | `getAll(scope)` | the step capture (`ToolStep.capture`, `packages/core/tools/src/step.ts`) and the prompt assembly |
| `0.2.2-rc.*` | `definitions(scope, toolSet)` | `schemas()`, the executor's own description, and prompt sections |

Both are ordinary instance methods, and the traceable service view other callers
hold forwards its reads to that same instance
(`Symbol.for('cordis.original')`), so one shadow is seen by every reader. The
shadow chains: if another plugin already wrapped the method, both wrappers stay.

**What hiding means.** On the `getAll` generation a hidden tool is not merely
invisible — a step declares the entries `getAll` returned and its calls execute
only those, so the tool is also not dispatchable in that step. On the
`definitions` generation the model-facing list is filtered the same way; the
step's admitted set is resolved from registrations, so a caller that passes that
set by hand still reaches the tool — nothing in a normal step offers its name.

**What it never does.** It does not unregister anything, edit a session, or
change what a scope may register. A hidden tool stays registered and stays
resolvable through `ctx.tools.get(name)`, and unmounting the plugin restores it
without a restart.

**Scope of the list.** The hide list is one deployment's configuration: it
applies to every agent that deployment runs. To scope it to one preset, mount the
plugin in a deployment (profile) that composes only that preset.

## Install

```sh
dsh plugin add github:argszero/dsh-own-tool-filter
```

Then configure the mount it ships (`cordis.patch.yml`) — or add the entry to your
own profile:

```yaml
- id: own-tool-filter
  name: '@argszero/dsh-own-tool-filter'
  inject: [tools]
  config:
    hide: [glob, grep, todo_write, present, wait_agent, workflow, subagent_fork, create_goal]
    hidePrefixes: [mcp__github__]
```

npm publishing is not available to this account, so the git channel above is the
distribution channel; the repository carries the built `lib/` that channel
installs.

## Configuration

Every field is optional.

| field | type | default | what it does |
|---|---|---|---|
| `mode` | `'hide' \| 'observe' \| 'off'` | `'hide'` | `hide` removes matching tools; `observe` counts what it *would* remove and removes nothing; `off` mounts nothing. A misspelled value falls back to `observe`, so a typo costs numbers, not tools. |
| `hide` | `string[]` | `[]` | Exact names to hide, written as the model sees them. |
| `hidePrefixes` | `string[]` | `[]` | Name prefixes, for generated families: `mcp__` hides every MCP tool, `mcp__github__` hides one server's. |
| `keep` | `string[]` | `['run_code']` | Names never hidden, whatever else matches. `run_code` is always protected: it is the PTC program entry, and the core refuses to restrict it for the same reason. |
| `report` | `boolean` | `true` | Log the mount, the removals and the unmount. |

A `hide` entry that matches nothing is reported (once, at read time) and
ignored, rather than failing the turn: a deployment's tool surface changes
between harness versions, and a plugin that breaks the step over drift is worse
than the drift it reports.

### Start in `observe`

```yaml
config:
  mode: observe
  hide: [glob, grep, todo_write]
```

With `observe`, the log states how many tools of *this* deployment would go away
and names them. Switch to `hide` once the list is right.

## What this does not solve

- It is a **hide list**, not a per-session switch: the panel that reported
  #14929 still needs its own per-session state if it wants to toggle tools at
  runtime. What the plugin removes is the structural obstacle — a name the
  registry would never let a restriction reach.
- It hides by name, so two tools that share a name across scopes are both hidden.
- Guidance prose a tool registers in a prompt section is generated from the list
  the plugin has already filtered where the registry renders it from that list;
  a section that captured its own tool list at registration time is not reached.

## Tests

```sh
npm test    # builds with tsc, then runs node --test
```

Two layers, both against the shipped packages rather than doubles:

- `test/filter.spec.mjs` drives the decision itself (the reported names,
  `run_code` protection, prefixes, the typo report) with no cordis and no
  registry;
- `test/plugin.spec.mjs` boots a real `Context`, the real `SystemPrompt` and
  `ToolsService`, mints a real agent scope with `createScope`, registers tools on
  that scope, and asserts through the registry's own projections
  (`definitions`, `schemas`, `get`).

The plugin's own counters are never the assertion: a plugin that reports its own
work can be wrong about it in exactly the way the reader cannot see.

## Verified against

`@deepseek-ai/dsh-tools@0.2.2-rc.5` with `@deepseek-ai/cordis@4.1.0` (the
`definitions` generation), read from the published packages and asserted by the
live mount tests above.

## License

MIT
