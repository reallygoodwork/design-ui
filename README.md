# Design UI

[![core on npm](https://img.shields.io/npm/v/@reallygoodwork/design-ui-core?label=design-ui-core)](https://www.npmjs.com/package/@reallygoodwork/design-ui-core) [![react on npm](https://img.shields.io/npm/v/@reallygoodwork/design-ui-react?label=design-ui-react)](https://www.npmjs.com/package/@reallygoodwork/design-ui-react) [![mcp on npm](https://img.shields.io/npm/v/@reallygoodwork/design-ui-mcp?label=design-ui-mcp)](https://www.npmjs.com/package/@reallygoodwork/design-ui-mcp)

Design by telling an AI agent what you need. Claude Code, or any agent that speaks MCP, works in a real design editor: the same canvas, layers and controls a person uses. You watch the changes land, and when you want to adjust something yourself, you jump in and do it. The agent carries on from there.

- **You describe it, the agent designs it.** The agent reads the design as JSON and makes the same changes a person would, instead of guessing from a screenshot. Each change says why it was made, and any of them can be undone.
- **Jump in anytime.** You and the agent work on one design, with one history, in an editor you put inside your own React app.
- **Rules keep it on track.** Lock a layout, allow only your brand colors, cap a font size. The rules live in the design file, so the agent, your team and your clients all work within them.
- **Ready to ship.** Render a saved design in React with `DesignView`, or export one HTML page.

To start, add the editor to your app (below), then connect your agent:

```bash
claude mcp add design -- npx @reallygoodwork/design-ui-mcp
```

See [Working with an agent](#working-with-an-agent) for the details.

The docs explain each part with live examples: run `bun run dev` and open `http://localhost:5173`.

## Use it in your app

```bash
npm install @reallygoodwork/design-ui-core @reallygoodwork/design-ui-react
```

Both are on npm: [`@reallygoodwork/design-ui-core`](https://www.npmjs.com/package/@reallygoodwork/design-ui-core) and [`@reallygoodwork/design-ui-react`](https://www.npmjs.com/package/@reallygoodwork/design-ui-react). To let an AI agent edit designs, add the MCP server, [`@reallygoodwork/design-ui-mcp`](https://www.npmjs.com/package/@reallygoodwork/design-ui-mcp) (see [Working with an agent](#working-with-an-agent)).

Import the stylesheet once (see [Styling the editor in your app](#styling-the-editor-in-your-app)), then add an editor with rules:

```tsx
import type { Rule } from "@reallygoodwork/design-ui-core";
import * as UI from "@reallygoodwork/design-ui-react";
import "@reallygoodwork/design-ui-react/styles.css";

const rules: Rule[] = [
  { id: "title", target: { layerIds: ["title"] }, editableProperties: ["--color"] },
];

export const Editor = () => (
  <UI.Designer
    defaultLayers={[{ id: "title", type: "text", name: "Title", value: "Hello" }]}
    breakpoints={[{ id: "mobile", name: "Mobile", width: 375, height: 667, position: { x: 0, y: 0 } }]}
    rules={rules}
    role="editor"
  >
    <UI.DesignerContent>
      <UI.DesignerCanvas>
        <UI.DesignerFrame />
      </UI.DesignerCanvas>
      <UI.DesignPanel>
        <UI.DesignActionPanel />
      </UI.DesignPanel>
    </UI.DesignerContent>
  </UI.Designer>
);
```

Builders (`role="builder"`, the default) aren't limited by rules and can change them from the Rules tab. Editors work within them, and agents always count as editors.

## Working with an agent

An agent can read the design and its rules, pick up tasks you assign it, change the design, and resolve the task, always within the rules. It connects through `design-ui-mcp`, an MCP server that works in two ways:

- **In an open editor.** Give `Designer` an `agentUrl` (the default port is `ws://localhost:8790`). The server relays the agent's requests to the editor, and changes appear live.
- **On a design file.** Pass a file, as in `npx @reallygoodwork/design-ui-mcp ./design.json`. With no editor open, the server works on the file and saves each change. When an editor connects, it shows that file, and its changes are saved back.

To try it with the demo:

1. Add the server to your MCP client. For Claude Code, from this folder:
   ```bash
   claude mcp add design -- bun run agent
   ```
   Any MCP client works; the command is `bun run agent`, run from this folder. In your own app, it's `npx @reallygoodwork/design-ui-mcp`.
2. Run the editor (`bun run dev`) and open `/demo/`. The **Activity** tab says *Agent connected*.
3. Leave a task: press **C** and click a layer, or write in Activity, and choose **Task**. Keep *For the agent* ticked, or press **Assign to agent** on an existing task.
4. Ask the agent to work through its tasks, for example: *"Work through the open design tasks."*

The agent's tools: `get_design`, `get_rules`, `allowed_changes`, `list_tasks`, `wait_for_task`, `claim_task`, `apply_changes`, `set_token`, `reply`, `resolve_task`, `check_document` and `export_html`.
- Every change needs a reason, which shows next to the change in Activity.
- Changes are linked to their task, and you can undo or revert any of them.
- Agents can only make editing actions. Invalid ones, and ones the rules don't allow, are rejected before anything changes.

`useDesignerApi()` gives host apps the same abilities: `dispatch(action, { actor, reason })`, `annotate(…)`, and `exportDocument()`.

## Work on this repo

You need [Bun](https://bun.sh) 1.2 or later.

```bash
bun install
bun run dev
```

The docs open at `http://localhost:5173` and the demo editor at `http://localhost:5173/demo/`. Inside the repo, imports resolve to each package's source, so there's nothing to build while you work.

### Other commands

| Command | What it does |
| --- | --- |
| `bun run test` | Run the tests |
| `bun run lint` | Check formatting and lint rules |
| `bun run build` | Build the docs and the editor into `dist/` |
| `bun run preview` | Serve the production build |
| `bun run agent` | Start the MCP server for an agent |
| `bun run build:css` | Build the editor's stylesheet into `packages/react/styles.css`, for apps without Tailwind |
| `bun run build:packages` | Build `@reallygoodwork/design-ui-core`, `@reallygoodwork/design-ui-react` and `@reallygoodwork/design-ui-mcp` |
| `bun run smoke` | Build and pack the packages, install the tarballs in `apps/smoke`, and build it |
| `bun run example:plain-host` | Run a plain React app that hosts the editor with only that stylesheet |

## Styling the editor in your app

You don't need Tailwind. Import the built stylesheet once:

```ts
import "@reallygoodwork/design-ui-react/styles.css";
```

In this repo, `bun run build:css` builds it.

Everything in it applies only inside the editor: the `Designer` root and its popups carry the `ds` class, and every rule is scoped to it. It has no global reset, so the rest of your page keeps its own styles, and your page's styles don't leak into the editor. Load the fonts yourself (the editor uses Geist and Geist Mono, and falls back to the system font).

### Theming

The editor's colors, radius and fonts are CSS variables with a `--ds-` prefix. Override them on `.ds` in a stylesheet loaded after the editor's, or with a more specific selector:

```css
.ds {
  --ds-accent: oklch(60% 0.2 145);
  --ds-accent-strong: oklch(52% 0.2 145);
  --ds-radius: 4px;
  --ds-font-sans: "Inter", system-ui, sans-serif;
}
```

| Variable | What it colors |
| --- | --- |
| `--ds-canvas` | The canvas behind the frames, and tracks of tabs and segmented controls |
| `--ds-background` | Panels |
| `--ds-card` | Cards on the panels |
| `--ds-input`, `--ds-hover`, `--ds-selected`, `--ds-raised` | Fields, hovered rows, selected rows, and thumbs of tabs |
| `--ds-popover` | Menus, popovers and dialogs |
| `--ds-border`, `--ds-border-strong` | Lines |
| `--ds-foreground`, `--ds-muted-foreground` | Text, and quieter text |
| `--ds-ring` | Focus rings |
| `--ds-accent`, `--ds-accent-strong`, `--ds-accent-soft`, `--ds-accent-text` | Selection, primary actions and links |
| `--ds-destructive` | Deleting and errors |
| `--ds-cat-layer`, `--ds-cat-layout`, `--ds-cat-color`, `--ds-cat-type`, `--ds-cat-motion`, `--ds-cat-image` | Icons for each kind of control |
| `--ds-shadow-overlay` | Shadow under menus and dialogs |
| `--ds-radius` | Corner radius; smaller and larger radii are worked out from it |
| `--ds-font-sans`, `--ds-font-mono` | Labels and text, and values and code |

For dark mode, put the `dark` class on the editor's root or any element above it, like `<html>`. Dark values sit in `.dark .ds`; override them there.

## Packages

| Package | What it is |
| --- | --- |
| [`@reallygoodwork/design-ui-core`](https://www.npmjs.com/package/@reallygoodwork/design-ui-core) (`packages/core`) | The design format: types, actions, rules, validation, tokens, and HTML/CSS export. No UI. |
| [`@reallygoodwork/design-ui-react`](https://www.npmjs.com/package/@reallygoodwork/design-ui-react) (`packages/react`) | The editor's React components and hooks, `DesignView`, and `styles.css`. React 18 or 19. |
| [`@reallygoodwork/design-ui-mcp`](https://www.npmjs.com/package/@reallygoodwork/design-ui-mcp) (`packages/mcp`) | The MCP server, as the `design-ui-mcp` command. Node 20 or later. |

Inside the repo, imports resolve to each package's source through the `@design-ui/source` export condition. `bun run smoke` checks the packages the way an app would see them: from their tarballs, through their entry points only.

### Publishing

Releases go out when a PR is merged, and only after you approve them on npm:

1. In a PR, bump `version` in all three `packages/*/package.json` files, and the `@reallygoodwork/design-ui-core` dependency in `react` and `mcp` to match.
2. The **Release checks** job runs on the PR. It lints, tests, smoke-tests, and checks what's in each package. Its summary lists what merging will release.
3. Merge it. GitHub uploads the new version to npm, but it isn't public yet ([`release.yml`](.github/workflows/release.yml)).
4. On npmjs.com, open each package's **Staged Packages** tab and click **Approve**, core first. It asks for your 2FA code, then the version goes live. **Reject** cancels it.

A merge that doesn't change the version releases nothing. `bun run publish:packages --dry-run` runs the same checks locally.

The MCP server only accepts editor connections from pages served on this machine (`localhost`, `127.0.0.1`, `*.localhost`). To let an editor on another origin connect, start it with `--allow-origin https://your.app` or set `DESIGN_UI_ALLOWED_ORIGINS`.

## Tech stack

- React 18, TypeScript and Vite
- Tailwind CSS 4 and Base UI
- Vitest and Testing Library
- Biome for linting and formatting
