// Render dsh/lib/client.js slot components in Node without a browser.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import React from "react";
import { renderToString } from "react-dom/server";

const require = createRequire(import.meta.url);

function makeLocale() {
	const dictionaries = new Map();
	return {
		getSnapshot: () => ({
			active: "en",
			locales: [{ id: "en", label: "English" }],
			revision: dictionaries.size,
		}),
		subscribe: () => () => {},
		register(ns, locale, dict) {
			dictionaries.set(`${ns}:${locale}`, dict);
			return () => {};
		},
		bind(ns) {
			return (key, params) => {
				const template = dictionaries.get(`${ns}:en`)?.[key] ?? key;
				return params === undefined
					? template
					: template.replace(/\{(\w+)\}/g, (match, name) =>
							name in params ? String(params[name]) : match,
						);
			};
		},
	};
}

const standardProps = {
	sessionId: "session-test",
	useSessions: (selector) =>
		selector({ byId: { "session-test": { id: "session-test", retainedBy: { mainView: 1 } } } }),
	useSessionStatus: (selector) => selector({ get: () => ({ running: false }) }),
};

let loaded;
const fakeWindow = {
	__ModuleLoader__: {
		load({ id, factory }) {
			const req = (spec) => {
				if (spec === "react") return React;
				if (spec === "react/jsx-runtime") return require("react/jsx-runtime");
				if (spec === "react-dom") return require("react-dom");
				throw new Error(`unexpected require: ${spec}`);
			};
			loaded = { id, exports: factory(req) };
		},
	},
};

new Function(
	"window",
	readFileSync(new URL("../dsh/lib/client.js", import.meta.url), "utf8"),
)(fakeWindow);

if (!loaded) throw new Error("agent-mem dsh client: loader never called");
if (loaded.id !== "agent-mem") throw new Error(`unexpected loader id: ${loaded.id}`);

const regs = [];
const decorations = [];
const locale = makeLocale();
const ctx = {
	slots: {
		inject(_name, cb) {
			return cb();
		},
		register(options, component) {
			regs.push({ options, component });
			return () => {};
		},
	},
	commandUi: {
		decorate(decoration) {
			decorations.push(decoration);
			return () => {};
		},
	},
	locale,
	inject(_deps, cb) {
		cb(ctx);
		return { dispose: async () => {} };
	},
	effect(fn) {
		return fn();
	},
};

loaded.exports.apply(ctx);
if (regs.length === 0) throw new Error("agent-mem dsh client: registered no slots");

let closedHtmlLength = 0;
for (const { component } of regs) {
	closedHtmlLength += renderToString(React.createElement(component, standardProps)).length;
}
for (const decoration of decorations) decoration.ui.run({ sessionId: "session-test" });
let openHtmlLength = 0;
for (const { component } of regs) {
	openHtmlLength += renderToString(React.createElement(component, standardProps)).length;
}

if (openHtmlLength <= closedHtmlLength) {
	throw new Error(
		`expected open overlay to render more HTML (${openHtmlLength} <= ${closedHtmlLength})`,
	);
}

console.log(
	`[smoke:dsh] OK id=${loaded.id} slots=${regs.map((r) => `${r.options.name}#${r.options.id}`).join(",")} closed=${closedHtmlLength} open=${openHtmlLength}`,
);
