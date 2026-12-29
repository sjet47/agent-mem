// Minimal Cordis-context double for dsh Host plugin tests.
export function makeContext(session, options = {}) {
	const routes = new Map();
	const commands = new Map();
	const listeners = new Map();
	const sections = [];
	const disposers = [];

	const optionalServices = {};
	if (options.workingDirectory !== undefined) {
		optionalServices.workingDirectory = options.workingDirectory;
	}

	const extraSessions = new Map(Object.entries(options.sessions ?? {}));
	const ctx = {
		logger: { debug() {}, info() {}, warn() {}, error() {} },
		effect(fn) {
			const disposer = fn();
			const run = typeof disposer === "function" ? disposer : () => {};
			disposers.push(run);
			return run;
		},
		on(event, fn) {
			const list = listeners.get(event) ?? [];
			list.push(fn);
			listeners.set(event, list);
			return () => {};
		},
		get(name) {
			if (name in optionalServices) return optionalServices[name];
			if (name === "sessions") return ctx.sessions;
			return undefined;
		},
		sessions: {
			get(id) {
				const key = String(id);
				if (key === String(session.id)) return session;
				return extraSessions.get(key);
			},
			list() {
				return [session, ...extraSessions.values()];
			},
		},
		commands: {
			register(definition) {
				commands.set(definition.name, definition);
				return () => {};
			},
		},
		connection: {
			fetch: {
				register(route) {
					routes.set(route.path, route);
					return () => {};
				},
			},
		},
		inject(_deps, callback) {
			return callback(ctx) ?? { dispose: async () => {} };
		},
		...optionalServices,
	};

	return {
		ctx,
		routes,
		commands,
		listeners,
		sections,
		async disposeAll() {
			for (const disposer of disposers.reverse()) await disposer();
			disposers.length = 0;
		},
		emit(event, ...args) {
			for (const fn of listeners.get(event) ?? []) fn(...args);
		},
		async waterfall(event, payload, base) {
			const chain = listeners.get(event) ?? [];
			let index = -1;
			const next = async () => {
				index += 1;
				const fn = chain[index];
				if (fn === undefined) return base;
				return fn(payload, next);
			};
			return next();
		},
		makeAgent(id, overrides = {}) {
			const agent = {
				id,
				session:
					String(id) === String(session.id)
						? session
						: { id, header: { cwd: session.header.cwd } },
				ctx: {
					inject(_deps, callback) {
						callback({
							systemPrompt: {
								section(section) {
									sections.push(section);
									return () => {};
								},
							},
						});
						return { dispose: async () => {} };
					},
				},
			};
			return Object.assign(agent, overrides);
		},
	};
}

export async function jsonOf(response) {
	return JSON.parse(await response.text());
}
