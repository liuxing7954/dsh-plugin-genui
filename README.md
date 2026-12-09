# Generative UI for DSH

**Agents answer with charts, diagrams, maps, plans, and forms rendered inline in the DeepSeek Harness (DSH) chat.**

Migrated to DSH from [anh-chu/paseo-plugin-genui](https://github.com/anh-chu/paseo-plugin-genui) (forked from [ComicBit/bb-plugin-genui](https://github.com/ComicBit/bb-plugin-genui), Apache-2.0) to run natively on DSH (`>=0.2.1-rc.1 <0.3.0`) with zero host modifications via Cordis bundle patching, Lazy-CJS web client injection, and owner-authenticated HTTP RPCs.

## Install

Install directly into your DSH profile:

```bash
dsh plugin --profile web add liuxing7954/dsh-plugin-genui
```

Or from a local checkout:

```bash
dsh plugin --profile web add /path/to/dsh-plugin-genui
```

Then start DSH normally:

```bash
dsh --profile web
```

## What an answer looks like

The agent writes a UI spec as a ```ui block in its reply, after a plain answer sentence. If a block fails, the plugin asks the agent once to fix it. Agents can also pass a spec and a one-sentence answer to the optional `render_ui` tool, which validates the spec first and displays the card inline in the tool view.

A spec looks like this:

~~~
```ui
$seats = 12
$plan = "Pro"
price = $plan == "Pro" ? 29 : 12
Card("Estimate", [
  Row([Choice($plan, ["Basic", "Pro"]), Slider($seats, 1, 50, label: "Seats")]),
  Metric("Total", "$" + fmt(price * $seats)),
  Button("Go with " + $plan, Send("Go with " + $plan), variant: "primary")
])
```
~~~

DSH renders a live card with interactive controls. Moving sliders or toggling choices recomputes derived expressions in the browser without another model call. Clicking action buttons queues or sends your reply back to the session.

## Replies you build

Cards can collect a reply before anything is sent. A button with `Queue(text)` adds its text to your reply instead of sending it. `comments: true` adds a Comment action to each item of a `Plan`, `Steps`, `List`, `Table`, `Findings`, `Decision`, or `OptionCards`, and `editable: true` lets you rewrite an item's text. `Other()` opens a box for free-form input. A docked queue panel above the composer shows queued parts where you can remove items, send them together, or clear them.

## Components (88 across 10 groups)

| Group | Components |
| --- | --- |
| **Layout** | `Card` · `Row` · `Stack` · `Grid` · `Tabs` · `Details` · `Divider` · `Carousel` |
| **Content** | `Text` · `Callout` · `Draft` · `Metric` · `Badge` · `Icon` · `KeyValue` · `Image` · `File` · `Entity` · `Sources` · `List` |
| **Data** | `Table` · `Chart` (bar, line, area, pie, scatter, radar, funnel, heatmap) · `Sparkline` · `Progress` · `Gauge` · `SegmentedBar` · `Steps` · `Timeline` · `Calendar` · `CalendarHeatmap` · `Tree` · `Code` · `Snippet` · `Diff` · `Diagram` |
| **Media** | `ImageSearch` · `Gallery` · `Map` · `Hotspots` |
| **Inputs** | `Slider` · `Stepper` · `Toggle` · `Choice` · `Radio` · `Select` · `Checklist` · `ListEditor` · `Input` · `TextArea` · `DateInput` · `Rating` · `OptionCards` · `Swatches` · `EditableTable` · `Button` · `Form` · `FollowUps` · `Other` |
| **Widgets** | `Timer` · `Quiz` · `Flashcards` · `Walkthrough` |
| **Project** | `Changes` · `Commits` · `PullRequest` · `Threads` · `Tests` · `Json` |
| **Dev** | `Logs` · `StackTrace` · `Findings` · `Coverage` · `Dependencies` · `Pipeline` · `Benchmark` · `Waterfall` · `Treemap` |
| **Manage** | `Board` · `Roadmap` · `Status` · `Plan` · `Decision` · `Estimate` · `Environments` |
| **Evidence** | `Acceptance` · `Compare` · `Transcript` · `Provenance` |

## Slash commands & surfaces

- `/genui [prompt]` — Send Generative UI formatting instructions (with optional prompt) to the active session.
- `/genui-demo [ComponentName]` — Render a live interactive Gen-UI gallery example directly in chat (for example `/genui-demo Decision`).
- `/genui-gallery` — Open the **Gen-UI Gallery** panel (also accessible from the left sidebar) to browse examples and test specs in the Playground.
- **Plugins -> dsh-plugin-genui** — Configure automatic instructions, auto-repair, web lookups, and extra readable folders (`$DSH_HOME/genui/settings.json`).

## Architecture & Development

```bash
pnpm install
npm run typecheck
npm test
npm run build
```

- `src/dsh/server.ts` -> bundled to `dist/server.js` (Cordis host plugin: `shellEnv` for `$DSH_THREAD_STORAGE`, `systemPrompt`, `render_ui` tool, `turn/end` auto-repair, slash commands, and owner-authenticated `POST /genui/api`).
- `src/dsh/client.tsx` + `src/client/compat/*` -> bundled to `dist/client.js` (Lazy-CJS module for DSH Web UI slots and Web DOM compatibility layer preserving upstream `shared/` and `client/components/*`).

## License

[Apache-2.0](LICENSE). Upstream Paseo port by [anh-chu](https://github.com/anh-chu/paseo-plugin-genui); original DSL, component catalog, and gallery examples by [ComicBit](https://github.com/ComicBit/bb-plugin-genui). Excalifont is under the SIL Open Font License (`assets/fonts/Excalifont-OFL.txt`).
