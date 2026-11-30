/**
 * Lets an agent (Claude Code, Claude Desktop, any MCP client) work on a
 * design: read it, pick up tasks the designer assigns, change it with a reason
 * for each change, reply, and resolve.
 *
 * Speaks MCP over stdio to the agent, and relays to the open editor over a
 * WebSocket on localhost. Start it from your MCP client, e.g.
 *   claude mcp add design -- npx @reallygoodwork/design-ui-mcp
 * then open the editor. The Activity tab shows "Agent connected".
 *
 * Give it a design file to work without a browser:
 *   npx @reallygoodwork/design-ui-mcp design.json
 * With no editor open, it answers from the file and saves each change.
 * When an editor connects, it shows the file there, relays as above, and
 * saves what the editor sends back. Agents always edit as the editor role,
 * so the design's rules apply either way.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
	AGENT_PORT,
	type AgentRequest,
	type AgentResponse,
	createHeadlessEditor,
	type DesignDocument,
	type EditorEvent,
	type HeadlessEditor,
	handleAgentRequest,
	loadDocument,
	type ServerEvent,
	type TaskView,
} from "@reallygoodwork/design-ui-core";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

const port = Number(process.env.DESIGN_UI_AGENT_PORT ?? AGENT_PORT);
const REQUEST_TIMEOUT = Number(
	process.env.DESIGN_UI_AGENT_TIMEOUT_MS ?? 15_000
);
// stdout belongs to MCP; anything for people goes to stderr.
const say = (...parts: unknown[]) => console.error("[design-ui-mcp]", ...parts);

/* ── The design file, when there is one ───────────────────────────────── */

// The first argument that isn't a flag. (--role is accepted for clarity;
// agents always edit as the editor role.)
const FLAGS_WITH_VALUES = new Set(["--role", "--allow-origin"]);
const args = process.argv.slice(2);
const filePath = args.find(
	(arg, i) => !arg.startsWith("--") && !FLAGS_WITH_VALUES.has(args[i - 1])
);
const file = filePath ? resolvePath(filePath) : null;

/* ── Who may connect ──────────────────────────────────────────────────── */

// Browsers let any web page open a WebSocket to localhost, so the server
// checks the Origin header. Pages served from this machine may connect; any
// other origin must be allowed by name with --allow-origin (repeatable) or
// DESIGN_UI_ALLOWED_ORIGINS (comma-separated). Clients that send no Origin are
// local programs, not web pages, and already have this user's access.
const allowedOrigins = new Set(
	[
		...args.flatMap((arg, i) =>
			args[i - 1] === "--allow-origin" ? [arg] : []
		),
		...(process.env.DESIGN_UI_ALLOWED_ORIGINS ?? "").split(","),
	]
		.map((origin) => origin.trim().replace(/\/+$/, ""))
		.filter(Boolean)
);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const isAllowedOrigin = (origin: string | undefined): boolean => {
	if (origin === undefined) return true;
	if (allowedOrigins.has(origin)) return true;
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return false;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return false;
	return LOCAL_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost");
};

const readDesign = (path: string): DesignDocument => {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		say(
			`Can't read ${path}. Pass an existing design file (exported from the editor).`
		);
		process.exit(1);
	}
	const loaded = loadDocument(text);
	if (!loaded.ok) {
		for (const p of loaded.problems)
			say(`${path}: ${p.path || "(root)"}: ${p.message}`);
		process.exit(1);
	}
	return loaded.document;
};

/** Writes the design, all at once, so a crash never leaves half a file. */
const saveDesign = (document: DesignDocument) => {
	if (!file) return;
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(document, null, 2)}\n`);
	renameSync(tmp, file);
};

let headless: HeadlessEditor | null = null;
const setDesign = (document: DesignDocument) => {
	headless = createHeadlessEditor(document);
	headless.onChange(() => headless && saveDesign(headless.document()));
};
if (file) {
	setDesign(readDesign(file));
	say(`working on ${file}`);
}

/* ── The editor end ───────────────────────────────────────────────────── */

// Every open editor stays connected; requests go to the one in use.
// (Disconnecting older tabs made them reconnect and push each other off.)
const editors: WebSocket[] = [];
/** The editor the designer last used (focused, or assigned a task in). */
let active: WebSocket | null = null;
const current = () =>
	active?.readyState === WebSocket.OPEN
		? active
		: [...editors].reverse().find((ws) => ws.readyState === WebSocket.OPEN);
const pending = new Map<
	string,
	{
		resolve: (v: unknown) => void;
		reject: (e: Error) => void;
		timer: ReturnType<typeof setTimeout>;
		/** The editor it went to, so a disconnect can fail it at once. */
		ws: WebSocket;
	}
>();
const waiting: ((task: TaskView) => void)[] = [];

/** Something an editor sent unasked. */
const onEditorEvent = (ws: WebSocket, message: EditorEvent) => {
	// The editor's design changed: it's the latest, so keep and save it.
	if (message.event === "document") {
		if (!file) return;
		// Only a valid design is written over the file.
		const loaded = loadDocument(message.document);
		if (!loaded.ok) {
			say("ignored a design from the editor that isn't valid");
			return;
		}
		setDesign(loaded.document);
		saveDesign(loaded.document);
		return;
	}
	if (message.event === "active" || message.event === "task_assigned")
		active = ws;
	if (message.event === "task_assigned") {
		const next = waiting.shift();
		// Only wakes a waiting call; the editor's task list is the record.
		if (next) next(message.task);
	}
};

const wss = new WebSocketServer({
	port,
	host: "127.0.0.1",
	verifyClient: ({ origin }: { origin?: string }) => {
		if (isAllowedOrigin(origin)) return true;
		say(
			`refused a connection from ${origin}. To allow it, start with --allow-origin ${origin}`
		);
		return false;
	},
});
wss.on("listening", () =>
	say(`waiting for the editor on ws://localhost:${port}`)
);
wss.on("error", (error) => say("WebSocket server error:", error.message));
wss.on("connection", (ws) => {
	editors.push(ws);
	alive.set(ws, true);
	ws.on("pong", () => alive.set(ws, true));
	say(`editor connected (${editors.length} open)`);
	// Show the file's design in the editor that just opened.
	if (headless)
		ws.send(
			JSON.stringify({
				event: "load_document",
				document: headless.document(),
			} satisfies ServerEvent)
		);
	ws.on("message", (data) => {
		let message: AgentResponse | EditorEvent;
		try {
			message = JSON.parse(String(data));
		} catch {
			return;
		}
		if ("event" in message) {
			onEditorEvent(ws, message);
			return;
		}
		const call = pending.get(message.id);
		if (!call) return;
		pending.delete(message.id);
		clearTimeout(call.timer);
		if (message.ok) call.resolve(message.result);
		else call.reject(new Error(message.error));
	});
	ws.on("close", () => {
		// Requests this editor won't answer now fail at once, not at the timeout.
		for (const [id, call] of pending) {
			if (call.ws !== ws) continue;
			pending.delete(id);
			clearTimeout(call.timer);
			call.reject(
				new Error(
					"The editor disconnected before answering. Is the tab still open?"
				)
			);
		}
		if (active === ws) active = null;
		const index = editors.indexOf(ws);
		if (index !== -1) editors.splice(index, 1);
		say("editor disconnected");
	});
});

// Drop editors that stopped answering, like a tab closed mid-handshake or a
// sleeping laptop, so requests never go to a dead socket.
const alive = new WeakMap<WebSocket, boolean>();
setInterval(() => {
	for (const ws of [...editors]) {
		if (!alive.get(ws)) {
			ws.terminate();
			continue;
		}
		alive.set(ws, false);
		ws.ping();
	}
}, 10_000).unref();

const NO_EDITOR = `No editor is connected. Open an editor with agentUrl set and check the Activity tab says "Agent connected". Its agentUrl must be ws://localhost:${port}.`;

/** Sends one request to the editor and waits for its answer. */
const ask = (method: string, params?: unknown): Promise<unknown> =>
	new Promise((resolve, reject) => {
		const editor = current();
		if (!editor && headless) {
			// No editor open: answer from the design file.
			try {
				resolve(
					handleAgentRequest(
						{ id: randomUUID(), method, params } as AgentRequest,
						headless
					)
				);
			} catch (error) {
				reject(error);
			}
			return;
		}
		if (!editor) return reject(new Error(NO_EDITOR));
		const id = randomUUID();
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(
				new Error(
					`The editor didn't answer ${method} in ${REQUEST_TIMEOUT / 1000}s`
				)
			);
		}, REQUEST_TIMEOUT);
		pending.set(id, { resolve, reject, timer, ws: editor });
		editor.send(JSON.stringify({ id, method, params }));
	});

/* ── The agent end ────────────────────────────────────────────────────── */

const text = (value: unknown) => ({
	content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});
const failed = (error: unknown) => ({
	isError: true,
	content: [
		{
			type: "text" as const,
			text: error instanceof Error ? error.message : String(error),
		},
	],
});
const run = (method: string, params?: unknown) =>
	ask(method, params).then(text, failed);

const server = new McpServer(
	{ name: "design-ui", version: "0.1.0" },
	{
		instructions: [
			"Design UI is a design editor. A designer leaves tasks on layers and tokens and can assign them to you.",
			"Work a task like this: list_tasks (or wait_for_task), claim_task, get_design, then apply_changes with a reason the designer will read, then resolve_task with a one-line summary.",
			"Prefer design tokens over raw values: a property set to var(--color-text-muted) follows themes and breakpoints.",
			"If the task is unclear, reply with a question instead of guessing, and leave it open.",
		].join("\n"),
	}
);

server.registerTool(
	"get_design",
	{
		title: "Read the design",
		description:
			"The whole design: layers with their --css-properties (base and per-breakpoint overrides), breakpoints, frame styles, tokens with their modes, and the rules for editing. Read it before changing anything.",
		annotations: { readOnlyHint: true },
	},
	() => run("get_design")
);

server.registerTool(
	"list_tasks",
	{
		title: "List tasks",
		description:
			"Open tasks the designer left, each with what it's about (a layer, a property, a token), the values there now, replies, and changes already made for it. `assigned` is true when it's handed to you.",
		inputSchema: {
			include_resolved: z
				.boolean()
				.optional()
				.describe("Also list resolved tasks"),
		},
		annotations: { readOnlyHint: true },
	},
	({ include_resolved }) =>
		run("list_tasks", { includeResolved: include_resolved })
);

server.registerTool(
	"wait_for_task",
	{
		title: "Wait for a task",
		description:
			"Waits until the designer assigns a task to you, then returns it. Returns at once if one is already waiting. Use it to keep working through tasks as they come in.",
		inputSchema: {
			timeout_seconds: z
				.number()
				.int()
				.min(1)
				.max(300)
				.optional()
				.describe("How long to wait; 120 by default"),
		},
		annotations: { readOnlyHint: true },
	},
	async ({ timeout_seconds = 120 }) => {
		try {
			const open = (await ask("list_tasks")) as TaskView[];
			const ready = open.find((t) => t.assigned && !t.claimedBy);
			if (ready) return text(ready);
		} catch (error) {
			return failed(error);
		}
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				const index = waiting.indexOf(take);
				if (index !== -1) waiting.splice(index, 1);
				resolve(
					text({
						task: null,
						message: `No task was assigned in ${timeout_seconds}s.`,
					})
				);
			}, timeout_seconds * 1000);
			const take = (task: TaskView) => {
				clearTimeout(timer);
				resolve(text(task));
			};
			waiting.push(take);
		});
	}
);

server.registerTool(
	"claim_task",
	{
		title: "Claim a task",
		description:
			"Tells the designer you're working on a task; it shows as in progress in their Activity tab.",
		inputSchema: { task_id: z.string() },
	},
	({ task_id }) => run("claim_task", { taskId: task_id })
);

const ACTION = z
	.object({
		type: z
			.enum([
				"UPDATE_LAYER_CSS",
				"UPDATE_LAYER_VALUE",
				"UPDATE_LAYER_NAME",
				"UPDATE_LAYER_ELEMENT_TYPE",
				"ADD_LAYER",
				"DELETE_LAYERS",
				"MOVE_LAYER",
				"UPDATE_FRAME_STYLES",
			])
			.describe("What to do"),
		payload: z
			.record(z.string(), z.unknown())
			.describe(
				"UPDATE_LAYER_CSS { id, css: { '--prop': 'value' }, breakpointId? } (empty string removes a value; breakpointId targets an override, omit for base). UPDATE_LAYER_VALUE { id, value }. UPDATE_LAYER_NAME { layerId, name }. ADD_LAYER { layer: { id, type: 'text'|'frame'|'image', name, value, cssVars }, targetLayerId, position: 'before'|'inside'|'after' }. DELETE_LAYERS { layerIds }. MOVE_LAYER { layerIds, targetId, position: 'before'|'on'|'after' }. UPDATE_FRAME_STYLES { css }."
			),
	})
	.describe("One edit");

server.registerTool(
	"apply_changes",
	{
		title: "Change the design",
		description:
			"Applies edits, all or none: if any is invalid, nothing changes and the error says which. Each change shows in the designer's history with your reason, and is linked to the task when task_id is given. The designer can undo or revert any of them.",
		inputSchema: {
			reason: z
				.string()
				.min(1)
				.describe(
					"Why, in a sentence the designer will read next to the change"
				),
			actions: z.array(ACTION).min(1),
			task_id: z.string().optional().describe("The task these changes are for"),
		},
	},
	({ reason, actions, task_id }) =>
		run("apply_changes", { reason, actions, taskId: task_id })
);

server.registerTool(
	"set_token",
	{
		title: "Add or update a token",
		description:
			"Adds a design token, or replaces the one with the same path. Values can alias another token ({color.neutral.900}) or compose them (color-mix(in oklch, {color.brand} 40%, white)). modes give values per theme, brand or breakpoint: [{ when: { theme: 'dark' }, value: '…' }].",
		inputSchema: {
			reason: z.string().min(1),
			task_id: z.string().optional(),
			token: z.object({
				path: z.string().describe("Dotted, like color.bg.page"),
				type: z.enum([
					"color",
					"dimension",
					"fontFamily",
					"fontWeight",
					"number",
					"shadow",
				]),
				tier: z.enum(["primitive", "semantic", "component"]),
				value: z.string(),
				modes: z
					.array(
						z.object({
							when: z.record(z.string(), z.string()),
							value: z.string(),
						})
					)
					.optional(),
				description: z.string().optional(),
			}),
		},
	},
	({ reason, task_id, token }) =>
		run("set_token", { reason, token, taskId: task_id })
);

server.registerTool(
	"reply",
	{
		title: "Reply on a task or comment",
		description:
			"Posts in a thread without resolving it: a question when something's unclear, or a progress update.",
		inputSchema: { annotation_id: z.string(), body: z.string().min(1) },
	},
	({ annotation_id, body }) =>
		run("reply", { annotationId: annotation_id, body })
);

server.registerTool(
	"resolve_task",
	{
		title: "Resolve a task",
		description:
			"Marks a task done, with a one-line summary of what you changed. The designer can reopen it.",
		inputSchema: { task_id: z.string(), summary: z.string().min(1) },
	},
	({ task_id, summary }) => run("resolve_task", { taskId: task_id, summary })
);

server.registerTool(
	"get_rules",
	{
		title: "Get the editing rules",
		description:
			"The design's editing rules. You edit as the editor role, so every change is checked against them: what can change, which values are allowed, and which layers are locked.",
		inputSchema: {},
		annotations: { readOnlyHint: true },
	},
	() => run("get_rules")
);

server.registerTool(
	"allowed_changes",
	{
		title: "What can change on a layer",
		description:
			"What the rules let you change on one layer: editable properties (null means any), value limits per property (tokens only, ranges, lists), whether its content and structure can change, which children it can take, and whether larger breakpoints can override it. Check before changing a layer.",
		inputSchema: { layer_id: z.string() },
		annotations: { readOnlyHint: true },
	},
	({ layer_id }) => run("allowed_changes", { layerId: layer_id })
);

server.registerTool(
	"check_document",
	{
		title: "Check the design against its rules",
		description:
			"Lists every place the design breaks its own rules, with the rule and the layer. Empty when it follows them.",
		inputSchema: {},
		annotations: { readOnlyHint: true },
	},
	() => run("check_document")
);

server.registerTool(
	"export_html",
	{
		title: "Export the design as HTML and CSS",
		description:
			"The design as { html, css }: responsive, with a min-width media query per breakpoint and tokens as CSS custom properties.",
		inputSchema: {},
		annotations: { readOnlyHint: true },
	},
	() => run("export_html")
);

await server.connect(new StdioServerTransport());
say("MCP server ready");
