/**
 * The slice of declarativeNetRequest the extension's rules use
 * (web/extension/lib/rules.ts), compiled to matchers. The Electron build
 * applies these through webRequest; here they apply to the Bun main
 * process's own fetches directly (net.ts), which is the only traffic that
 * needs them — the page's own requests go through the bridge.
 */

/** The subset of declarativeNetRequest the extension's rules use. */
export interface HeaderInfo {
	header: string;
	operation: "set" | "append" | "remove";
	value?: string;
}

export interface Rule {
	id: number;
	priority?: number;
	condition: {
		urlFilter?: string;
		resourceTypes?: string[];
		tabIds?: number[];
		initiatorDomains?: string[];
	};
	action: {
		type: string;
		requestHeaders?: HeaderInfo[];
		responseHeaders?: HeaderInfo[];
	};
}

/** Set on every request the main process makes, and removed before it leaves. */
export const OWN_REQUEST_HEADER = "X-BitChord-Own";

interface Compiled {
	rule: Rule;
	url: RegExp | null;
}

/**
 * `||host/path*part` → a regex over the whole URL (DNR's urlFilter syntax:
 * `||` anchors a domain, `|` the start or end, `*` is anything, `^` a separator).
 */
export function compileUrlFilter(filter: string): RegExp {
	let source = "";
	let rest = filter;
	if (rest.startsWith("||")) {
		source = "^[a-z][a-z0-9+.-]*://(?:[^/?#]*\\.)?";
		rest = rest.slice(2);
	} else if (rest.startsWith("|")) {
		source = "^";
		rest = rest.slice(1);
	}
	const anchoredEnd = rest.endsWith("|");
	if (anchoredEnd) rest = rest.slice(0, -1);
	for (const char of rest) {
		if (char === "*") source += ".*";
		else if (char === "^") source += "(?:[^a-zA-Z0-9_.%-]|$)";
		else source += char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
	}
	if (anchoredEnd) source += "$";
	return new RegExp(source, "i");
}

const dynamicRules = new Map<number, Compiled>();
const sessionRules = new Map<number, Compiled>();

function compile(rule: Rule): Compiled {
	return { rule, url: rule.condition.urlFilter ? compileUrlFilter(rule.condition.urlFilter) : null };
}

export function updateRules(
	scope: "dynamic" | "session",
	options: { removeRuleIds?: number[]; addRules?: Rule[] },
): void {
	const rules = scope === "dynamic" ? dynamicRules : sessionRules;
	for (const id of options.removeRuleIds ?? []) rules.delete(id);
	for (const rule of options.addRules ?? []) rules.set(rule.id, compile(rule));
}

export interface RequestContext {
	url: string;
	/** The hostname of the page that made it, for `initiatorDomains`. */
	initiator: string | null;
}

function matches({ rule, url }: Compiled, request: RequestContext): boolean {
	const { condition } = rule;
	if (url && !url.test(request.url)) return false;
	// The main process only makes its own fetches (the old `tabIds: [-1]`);
	// rules scoped to page tabs never match here.
	if (condition.resourceTypes && !condition.resourceTypes.includes("xmlhttprequest" as never)) return false;
	if (condition.tabIds && !condition.tabIds.includes(-1)) return false;
	if (condition.initiatorDomains) {
		const host = request.initiator;
		if (!host) return false;
		if (!condition.initiatorDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))) return false;
	}
	return true;
}

/** Every matching rule, highest priority first (as DNR applies modifyHeaders). */
function matching(request: RequestContext): Rule[] {
	const found: Rule[] = [];
	for (const rules of [sessionRules, dynamicRules]) {
		for (const compiled of rules.values()) {
			if (compiled.rule.action.type === "modifyHeaders" && matches(compiled, request)) found.push(compiled.rule);
		}
	}
	return found.sort((a, b) => (b.priority ?? 1) - (a.priority ?? 1));
}

/**
 * Applies `infos` to `headers` (case-insensitively), skipping headers a
 * higher-priority rule already changed: DNR lets the first one win.
 */
function apply(headers: Headers, infos: HeaderInfo[], touched: Set<string>): void {
	for (const info of infos) {
		const name = info.header.toLowerCase();
		if (touched.has(name)) continue;
		touched.add(name);
		if (info.operation === "remove") {
			headers.delete(info.header);
		} else if ((info.operation === "set" || info.operation === "append") && info.value !== undefined) {
			headers.set(info.header, info.value);
		}
	}
}

/** Request headers for a main-process fetch after the header rules. */
export function ruledRequestHeaders(url: string, initiator: string | null, init?: HeadersInit): Headers {
	const headers = new Headers(init);
	headers.delete(OWN_REQUEST_HEADER);
	const touched = new Set<string>();
	for (const rule of matching({ url, initiator })) apply(headers, rule.action.requestHeaders ?? [], touched);
	return headers;
}

/** Response headers after the response rules (for proxied media). */
export function ruledResponseHeaders(url: string, initiator: string | null, response: Response): Headers {
	const headers = new Headers(response.headers);
	const touched = new Set<string>();
	for (const rule of matching({ url, initiator })) {
		if (rule.action.responseHeaders?.length) apply(headers, rule.action.responseHeaders, touched);
	}
	return headers;
}
