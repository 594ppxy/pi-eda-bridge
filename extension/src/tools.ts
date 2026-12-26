/**
 * Pi 云端桥接 —— 工具集
 *
 * 默认只读：读取、导航（打开工程/文档）、制造文件导出、invoke 只读白名单
 * 在面板「允许写操作 / 执行 JS」开关关闭时可用；invoke 任意 JS、创建
 * 工程/文档、打开下单页必须由用户在面板打开开关后才放行。下单工具只
 * 生成下单页 URL，绝不调用 place*Order、绝不付款。
 *
 * 每个工具的返回值就是 RPC 的 result 本体，中继负责再包 { ok, value }。
 * 工具自身的拒绝/友好错误以 { ok: false, error, hint } 结构化返回。
 */

export const PLUGIN_VERSION = '0.3.0';

export type ToolArgs = Record<string, any>;

export interface ToolContext {
	allowWrite: boolean;
	bridgeState: () => any;
}

export type ToolFn = (args: ToolArgs, ctx: ToolContext) => Promise<any>;

const DEFAULT_CTX: ToolContext = { allowWrite: false, bridgeState: () => undefined };

/** 逐项 try 的安全取值：getter 抛错或返回 undefined 时省略该字段 */
function pick<T>(fn: () => T | undefined): T | undefined {
	try {
		const v = fn();
		return v === undefined || v === null ? undefined : v;
	}
	catch {
		return undefined;
	}
}

/** 把对象里 undefined 的键删掉，保持结果干净可序列化 */
function compact<T extends Record<string, any>>(obj: T): T {
	for (const k of Object.keys(obj)) {
		if (obj[k] === undefined)
			delete obj[k];
	}
	return obj;
}

function errMsg(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

/** 账号信息：只回 username/nickname/avatar，绝不回 uuid/customerCode */
export function accountInfo(): Record<string, string | undefined> {
	const info = eda.sys_Environment.getUserInfo() ?? {};
	return compact({
		username: info.username,
		nickname: info.nickname,
		avatar: info.avatar,
	});
}

/**
 * hello 上报用的账号身份：展示字段 + uuid。
 * uuid 只在连接握手时发给中继计算绑定哈希（每个嘉立创账号只能绑定
 * 一个 Pi 账号），中继不落原文；工具返回值仍只带展示字段。
 */
export function accountIdentity(): Record<string, string | undefined> {
	const info = eda.sys_Environment.getUserInfo() ?? {};
	return compact({
		username: info.username,
		nickname: info.nickname,
		avatar: info.avatar,
		uuid: info.uuid,
	});
}

const DOC_TYPE_NAMES: Record<number, string> = {
	[-1]: 'HOME',
	0: 'BLANK',
	1: 'SCHEMATIC_PAGE',
	2: 'SYMBOL_COMPONENT',
	3: 'PCB',
	4: 'FOOTPRINT',
	5: 'PROJECT',
	12: 'PCB_2D_PREVIEW',
	15: 'PCB_3D_PREVIEW',
	26: 'PANEL',
};

const DOC_TYPE_SCHEMATIC_PAGE = 1;
const DOC_TYPE_PCB = 3;

interface CurrentDoc {
	documentType?: number;
	documentTypeName?: string;
}

/**
 * 当前文档类型。拿不到（无文档/接口抛错）返回 {}，调用方按「未知」处理：
 * 不拦截，但后续 API 调用必须自己 try/catch —— 真机实测在原理图页调
 * pcb_PrimitiveComponent.getAll() 会在 EDA 内部抛
 * "Cannot read properties of null (reading 'map')"，不是我们代码里的 map。
 */
async function currentDoc(): Promise<CurrentDoc> {
	try {
		const d = await eda.dmt_SelectControl.getCurrentDocumentInfo();
		if (!d || typeof d.documentType !== 'number')
			return {};
		return { documentType: d.documentType, documentTypeName: DOC_TYPE_NAMES[d.documentType] ?? `UNKNOWN(${d.documentType})` };
	}
	catch {
		return {};
	}
}

/** 文档类型不匹配时的友好结构化结果（ok:true，AI 能读懂并提示用户切文档） */
function wrongDoc(doc: CurrentDoc, flag: string, hint: string): any {
	return compact({
		[flag]: false,
		documentType: doc.documentType,
		documentTypeName: doc.documentTypeName,
		hint,
	});
}

async function projectInfo(): Promise<any> {
	let project: any = null;
	let document: any = null;
	try {
		const p = await eda.dmt_Project.getCurrentProjectInfo();
		if (p) {
			project = compact({
				name: pick(() => p.name),
				friendlyName: pick(() => p.friendlyName),
				uuid: pick(() => p.uuid),
				description: pick(() => p.description),
				lastModifiedAt: pick(() => p.lastModifiedAt),
				documents: pick(() => (Array.isArray(p.data) ? p.data : []).map((d: any) => compact({
					itemType: pick(() => d.itemType),
					uuid: pick(() => d.uuid),
					name: pick(() => d.name ?? d.friendlyName),
				}))),
			});
		}
	}
	catch (e) {
		project = { error: errMsg(e) };
	}
	try {
		const d = await eda.dmt_SelectControl.getCurrentDocumentInfo();
		if (d) {
			document = compact({
				documentType: pick(() => d.documentType),
				documentTypeName: pick(() => DOC_TYPE_NAMES[d.documentType as number]),
				uuid: pick(() => d.uuid),
				parentProjectUuid: pick(() => d.parentProjectUuid),
			});
		}
	}
	catch (e) {
		document = { error: errMsg(e) };
	}
	return { project, document };
}

const MAX_COMPONENTS = 500;

function otherValue(props: Record<string, string | number | boolean> | undefined): string | number | boolean | undefined {
	if (!props)
		return undefined;
	return props.Value ?? props.value ?? props.VALUE;
}

async function schematicComponents(): Promise<any> {
	const doc = await currentDoc();
	if (doc.documentType !== undefined && doc.documentType !== DOC_TYPE_SCHEMATIC_PAGE) {
		return {
			...wrongDoc(doc, 'isSchematic', '当前文档不是原理图页，请先在嘉立创 EDA 中打开原理图文档再调用 schematic_components'),
			count: 0,
			components: [],
		};
	}
	let all: any;
	try {
		all = await eda.sch_PrimitiveComponent.getAll(undefined, true);
	}
	catch (e) {
		return {
			...wrongDoc(doc, 'isSchematic', '读取原理图器件失败，当前可能未打开原理图文档，请先打开原理图页再试'),
			count: 0,
			components: [],
			detail: errMsg(e),
		};
	}
	if (!Array.isArray(all))
		all = [];
	const list = (all ?? []).slice(0, MAX_COMPONENTS).map((c: any) => {
		try {
			return compact({
				primitiveId: pick(() => c.getState_PrimitiveId()),
				designator: pick(() => c.getState_Designator()),
				name: pick(() => c.getState_Name()),
				value: pick(() => otherValue(c.getState_OtherProperty())),
				componentType: pick(() => c.getState_ComponentType()),
				componentName: pick(() => c.getState_Component()?.name),
				footprintName: pick(() => c.getState_Footprint()?.name),
				manufacturer: pick(() => c.getState_Manufacturer()),
				manufacturerId: pick(() => c.getState_ManufacturerId()),
				supplierId: pick(() => c.getState_SupplierId()),
				net: pick(() => c.getState_Net()),
				x: pick(() => c.getState_X()),
				y: pick(() => c.getState_Y()),
				rotation: pick(() => c.getState_Rotation()),
				addIntoBom: pick(() => c.getState_AddIntoBom()),
				addIntoPcb: pick(() => c.getState_AddIntoPcb()),
			});
		}
		catch (e) {
			return { error: errMsg(e) };
		}
	});
	return {
		isSchematic: true,
		count: all.length,
		truncated: all.length > MAX_COMPONENTS,
		components: list,
	};
}

/** 板框尺寸：取 BOARD_OUTLINE 层（11）的直线图元包围盒，弧线段不计，属近似值 */
async function boardOutline(): Promise<any> {
	try {
		// TPCB_LayersOfLine 未必包含板框层字面量 11，故用 any 绕过类型检查
		const lines = await eda.pcb_PrimitiveLine.getAll(undefined, 11 as any);
		if (!Array.isArray(lines) || lines.length === 0)
			return null;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const l of lines) {
			for (const [x, y] of [
				[pick(() => l.getState_StartX()), pick(() => l.getState_StartY())],
				[pick(() => l.getState_EndX()), pick(() => l.getState_EndY())],
			] as Array<[number | undefined, number | undefined]>) {
				if (x === undefined || y === undefined)
					continue;
				minX = Math.min(minX, x);
				maxX = Math.max(maxX, x);
				minY = Math.min(minY, y);
				maxY = Math.max(maxY, y);
			}
		}
		if (!Number.isFinite(minX))
			return null;
		const widthMil = maxX - minX;
		const heightMil = maxY - minY;
		return {
			segmentCount: lines.length,
			widthMil,
			heightMil,
			widthMm: Math.round(widthMil * 0.0254 * 100) / 100,
			heightMm: Math.round(heightMil * 0.0254 * 100) / 100,
			note: 'bounding box of straight segments on BOARD_OUTLINE layer; arcs not included, approximate',
		};
	}
	catch {
		return null;
	}
}

/** 飞线数：pcb_Document.getRatlines 分页查询的 total；拿不到就回 null 注明 */
async function ratlineCount(): Promise<{ count: number | null; note?: string }> {
	try {
		const page = await eda.pcb_Document.getRatlines({ limit: 1 });
		if (typeof page?.total === 'number')
			return { count: page.total };
		if (page && !page.hasMore && Array.isArray(page.items))
			return { count: page.items.length };
		return { count: null, note: 'ratline total not reported by API (calculation may not be started)' };
	}
	catch (e) {
		return { count: null, note: `unsupported: ${errMsg(e)}` };
	}
}

async function pcbInfo(): Promise<any> {
	const doc = await currentDoc();
	if (doc.documentType !== undefined && doc.documentType !== DOC_TYPE_PCB) {
		return {
			...wrongDoc(doc, 'isPcb', '当前文档不是 PCB，请先在嘉立创 EDA 中打开 PCB 文档再调用 pcb_info'),
			componentCount: 0,
			components: [],
			ratlineCount: null,
		};
	}
	let all: any;
	try {
		all = await eda.pcb_PrimitiveComponent.getAll();
	}
	catch (e) {
		// 真机：原理图页调此 API 在 EDA 内部抛 null.map，翻译成可读提示
		return {
			...wrongDoc(doc, 'isPcb', '读取 PCB 器件失败，当前可能未打开 PCB 文档，请先打开 PCB 再试'),
			componentCount: 0,
			components: [],
			ratlineCount: null,
			detail: errMsg(e),
		};
	}
	if (!Array.isArray(all))
		all = [];
	const list = (all ?? []).slice(0, MAX_COMPONENTS).map((c: any) => {
		try {
			return compact({
				primitiveId: pick(() => c.getState_PrimitiveId()),
				designator: pick(() => c.getState_Designator()),
				name: pick(() => c.getState_Name()),
				value: pick(() => otherValue(c.getState_OtherProperty())),
				layer: pick(() => c.getState_Layer()),
				footprintName: pick(() => c.getState_Footprint()?.name),
				manufacturer: pick(() => c.getState_Manufacturer()),
				manufacturerId: pick(() => c.getState_ManufacturerId()),
				supplierId: pick(() => c.getState_SupplierId()),
				padCount: pick(() => c.getState_Pads()?.length),
				x: pick(() => c.getState_X()),
				y: pick(() => c.getState_Y()),
				rotation: pick(() => c.getState_Rotation()),
			});
		}
		catch (e) {
			return { error: errMsg(e) };
		}
	});
	const [outline, ratlines] = await Promise.all([boardOutline(), ratlineCount()]);
	return compact({
		isPcb: true,
		componentCount: all.length,
		truncated: all.length > MAX_COMPONENTS,
		components: list,
		boardOutline: outline ?? undefined,
		ratlineCount: ratlines.count,
		ratlineNote: ratlines.note,
	});
}

function summarizeDrcError(e: any): any {
	if (e === null || e === undefined)
		return { message: String(e) };
	if (typeof e !== 'object')
		return { message: String(e) };
	return compact({
		type: pick(() => e.type),
		rule: pick(() => e.rule),
		net: pick(() => e.net),
		message: pick(() => e.message ?? e.description ?? e.errorMessage ?? e.title),
		primitiveCount: pick(() => (Array.isArray(e.primitives) ? e.primitives.length : undefined)),
	});
}

async function drcSide(check: () => Promise<Array<any>>): Promise<any> {
	try {
		const errors = await check();
		if (!Array.isArray(errors)) {
			// 返回 null/undefined 不是「0 个错误」，多半是该侧文档未打开
			return { errorCount: null, note: 'DRC 未返回结果，该侧文档可能未打开，请先打开对应文档再试' };
		}
		const arr = errors;
		const byType: Record<string, number> = {};
		for (const e of arr) {
			const t = pick(() => (e as any)?.type);
			if (typeof t === 'string')
				byType[t] = (byType[t] ?? 0) + 1;
		}
		return compact({
			errorCount: arr.length,
			byType: Object.keys(byType).length > 0 ? byType : undefined,
			errors: arr.slice(0, 50).map(summarizeDrcError),
			truncated: arr.length > 50 ? true : undefined,
		});
	}
	catch (e) {
		// 该侧文档未打开等情况：只在该侧回 error，不整体失败
		return { error: errMsg(e) };
	}
}

async function drcRun(args: ToolArgs): Promise<any> {
	const rawScope = String(args.scope || 'both').toLowerCase();
	const scope = rawScope === 'pcb' ? 'pcb' : (rawScope === 'sch' || rawScope === 'schematic') ? 'sch' : 'both'; // relay enum: all|schematic|pcb
	const doc = await currentDoc();
	const result: Record<string, any> = compact({ scope, documentTypeName: doc.documentTypeName });
	// 文档类型已知时，只跑匹配的一侧；另一侧明确 skipped，避免 EDA 内部空值抛错
	const pcbApplicable = doc.documentType === undefined || doc.documentType === DOC_TYPE_PCB;
	const schApplicable = doc.documentType === undefined || doc.documentType === DOC_TYPE_SCHEMATIC_PAGE;
	if (scope === 'pcb' || scope === 'both') {
		result.pcb = pcbApplicable
			? await drcSide(() => eda.pcb_Drc.check(false, false, true))
			: { skipped: true, hint: '当前文档不是 PCB，请先打开 PCB 文档再跑 PCB DRC' };
	}
	if (scope === 'sch' || scope === 'both') {
		result.sch = schApplicable
			? await drcSide(() => eda.sch_Drc.check(false, false, true))
			: { skipped: true, hint: '当前文档不是原理图页，请先打开原理图文档再跑原理图 DRC/ERC' };
	}
	return result;
}

/* ------------------------------------------------------------------ */
/* 通用：结构化友好错误 / 写开关守卫                                    */
/* ------------------------------------------------------------------ */

const WRITE_HINT = '请先在嘉立创 EDA 的「Pi 云端桥接」面板打开「允许写操作 / 执行 JS」开关（默认关闭），再重试。';

function fail(error: string, hint?: string, extra?: Record<string, any>): any {
	return compact({ ok: false, error, hint, ...extra });
}

function requireWrite(ctx: ToolContext, action: string): any | null {
	if (ctx?.allowWrite)
		return null;
	return fail(`${action} 需要写权限，当前为只读模式，已拒绝执行。`, WRITE_HINT, { allowWrite: false, rejected: true });
}

function strArg(args: ToolArgs, key: string): string | undefined {
	const v = args?.[key];
	return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

async function tryAsync<T>(fn: () => Promise<T>): Promise<{ value: T } | { error: string }> {
	try {
		return { value: await fn() };
	}
	catch (e) {
		return { error: errMsg(e) };
	}
}

/* ------------------------------------------------------------------ */
/* doctor                                                              */
/* ------------------------------------------------------------------ */

async function doctor(_args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const env = eda.sys_Environment;
	const edition = pick(() => env.isJLCEDAProEdition())
		? 'JLCEDA Pro（嘉立创 EDA 专业版）'
		: pick(() => env.isEasyEDAProEdition())
			? 'EasyEDA Pro'
			: pick(() => env.isProPrivateEdition()) ? 'Pro Private（私有化）' : undefined;
	const mode = pick(() => env.isOnlineMode())
		? 'online'
		: pick(() => env.isHalfOfflineMode())
			? 'half-offline'
			: pick(() => env.isOfflineMode()) ? 'offline' : undefined;
	const platform = pick(() => env.isWeb()) ? 'web' : pick(() => env.isClient()) ? 'client' : undefined;
	let bridge: any;
	try {
		bridge = ctx.bridgeState();
	}
	catch {
		bridge = undefined;
	}
	const info = await projectInfo().catch((e: unknown) => ({ error: errMsg(e) }));
	const project = info?.project && !info.project.error
		? compact({ name: info.project.name, friendlyName: info.project.friendlyName, uuid: info.project.uuid })
		: null;
	const document = info?.document && !info.document.error
		? compact({
				documentType: info.document.documentType,
				documentTypeName: info.document.documentTypeName,
				uuid: info.document.uuid,
				parentProjectUuid: info.document.parentProjectUuid,
			})
		: null;
	return compact({
		ok: true,
		plugin: { name: 'pi-eda-bridge', version: PLUGIN_VERSION },
		eda: compact({
			version: pick(() => env.getEditorCurrentVersion()),
			edition,
			platform,
			mode,
		}),
		account: compact({ nickname: pick(() => env.getUserInfo()?.nickname) }),
		connection: bridge
			? compact({ status: bridge.status, paired: bridge.paired, serverUrl: bridge.serverUrl, lastError: bridge.lastError })
			: { status: 'unknown', note: '桥接状态不可用' },
		allowWrite: !!ctx.allowWrite,
		currentProject: project,
		currentDocument: document,
		// eslint-disable-next-line ts/no-use-before-define -- TOOLS 在模块底部定义，doctor 运行时才调用
		tools: Object.keys(TOOLS),
		permissionHint: '扩展「允许外部交互」权限无法从插件内部直接探测；能连上中继并收到本 doctor 结果，即说明该权限已开启且连接正常。写操作另需面板「允许写操作 / 执行 JS」开关。',
	});
}

/* ------------------------------------------------------------------ */
/* invoke：官方 API JS 执行（只读白名单 / 写开关任意 JS）               */
/* ------------------------------------------------------------------ */

const INVOKE_MAX_CODE = 100 * 1024;
const INVOKE_DEFAULT_TIMEOUT_MS = 30_000;
const INVOKE_MAX_TIMEOUT_MS = 120_000;

const READONLY_METHOD_PREFIX = /^(?:get|is|has|check|list|query|search|find|count)(?=[A-Z0-9_]|$)/;
const READONLY_BLOCKED_NAMESPACES = new Set([
	'sys_Storage', // 可读 device_token 等扩展配置，绝不放行
	'sys_WebSocket',
	'sys_MessageBus',
	'sys_IFrame',
	'sys_Dialog',
	'sys_FileSystem', // 可读本地/扩展文件
	'sys_Window',
]);
const SYS_ENV_READONLY = new Set([
	'isWeb',
	'isClient',
	'isEasyEDAProEdition',
	'isJLCEDAProEdition',
	'isProPrivateEdition',
	'isOnlineMode',
	'isHalfOfflineMode',
	'isOfflineMode',
	'getEditorCurrentVersion',
	'isEditorCurrentVersionGreaterThanOrEqual',
	'isEditorCurrentVersionLessThanOrEqual',
	'getEditorCompliedDate',
]);
const WRITE_VERB = /^(?:place|create|delete|modify|set|save|open|close|remove|add|update|insert|move|copy|upload|reorder|activate|register|send|publish|subscribe|show|hide|zoom|tile|merge|generate|revoke)/;
const WRITE_VERB_CAMEL = /[a-z](?:Place|Create|Delete|Modify|Set|Save|Open|Close|Remove|Add|Update|Insert|Move|Copy|Upload|Reorder|Activate)(?=[A-Z]|$)/;

/** 把字符串字面量内容抹掉（保留引号），供只读校验扫描，避免字符串里的分号/动词误报 */
function stripStrings(code: string): string {
	return code.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, m => `${m[0]}${m[0]}`);
}

function validateReadonlyInvoke(rawCode: string): { ok: true; expr: string } | { ok: false; reason: string } {
	let code = rawCode.trim();
	let stripped = stripStrings(code);
	// 允许单个尾随分号，其余分号 = 多语句
	if (stripped.endsWith(';')) {
		code = code.slice(0, -1).trimEnd();
		stripped = stripStrings(code);
	}
	if (stripped.includes(';'))
		return { ok: false, reason: '只读模式只允许单条表达式，不允许多语句（分号）' };
	if (code.includes('`'))
		return { ok: false, reason: '只读模式不允许模板字符串' };
	if (stripped.includes('=>'))
		return { ok: false, reason: '只读模式不允许箭头函数/回调' };
	if (/(?:^|[^=!<>+\-*/%&|^])=(?![=>])|\+=|-=|\*=|\/=|%=|\+\+|--/.test(stripped))
		return { ok: false, reason: '只读模式不允许赋值' };
	if (/\b(?:function|class|new|delete|this|globalThis|window|document|eval|Function|constructor|__proto__|prototype|fetch|XMLHttpRequest|WebSocket|setTimeout|setInterval|require|import|process|Buffer|then|catch|finally)\b/.test(stripped))
		return { ok: false, reason: '只读模式不允许该标识符（函数构造/全局对象/Promise 链等）' };
	if (/\b(?:place|create|delete|modify|set|save|open|close|remove|add|update|insert|move|copy|upload|reorder|activate|register|send|publish|subscribe|show|hide)\b/i.test(stripped))
		return { ok: false, reason: '只读模式不允许写动词' };
	// (await eda.<ns>.<method>(...)).属性 —— 先校验括号内单条调用，再校验尾随属性链
	if (stripped.startsWith('(')) {
		let depth = 0;
		let closeIdx = -1;
		for (let i = 0; i < stripped.length; i++) {
			if (stripped[i] === '(') {
				depth++;
			}
			else if (stripped[i] === ')' && --depth === 0) {
				closeIdx = i;
				break;
			}
		}
		if (closeIdx < 0)
			return { ok: false, reason: '括号不配平' };
		const rest = stripped.slice(closeIdx + 1).trim();
		if (rest && !/^(?:\.[A-Z_$][\w$]*|\[\s*(?:\d+|''|"")\s*\])+$/i.test(rest))
			return { ok: false, reason: '只读模式只允许单条调用后接属性/下标访问' };
		const inner = validateReadonlyInvoke(stripped.slice(1, closeIdx).trim());
		if (!inner.ok)
			return inner;
		return { ok: true, expr: code };
	}
	const edaCount = (stripped.match(/\beda\s*\./g) ?? []).length;
	if (edaCount !== 1)
		return { ok: false, reason: '只读模式只允许单条 eda.<命名空间>.<方法>(...) 调用' };
	const calls = stripped.match(/[A-Z_$][\w$]*\s*\(/gi) ?? [];
	if (calls.length !== 1)
		return { ok: false, reason: '只读模式不允许嵌套函数调用' };
	const m = stripped.match(/^(?:await\s+)?eda\.([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/);
	if (!m)
		return { ok: false, reason: '只读模式只允许单条表达式 eda.<命名空间>.<方法>(...)' };
	const [, ns, method] = m;
	if (READONLY_BLOCKED_NAMESPACES.has(ns))
		return { ok: false, reason: `只读模式不允许访问 eda.${ns}（可能泄露凭据或触碰本地文件/连接）` };
	if (method === 'getUserInfo')
		return { ok: false, reason: '只读模式不允许 getUserInfo（账号信息请用 account_info / doctor，只回昵称等非敏感字段）' };
	if (method.endsWith('OrderUrl'))
		return { ok: false, reason: '下单页 URL 请用 order_open，且需打开写开关' };
	if (WRITE_VERB.test(method) || WRITE_VERB_CAMEL.test(method))
		return { ok: false, reason: `方法 ${method} 含写动词，只读模式拒绝` };
	const isSysEnvReadonly = ns === 'sys_Environment' && SYS_ENV_READONLY.has(method);
	if (!isSysEnvReadonly && !READONLY_METHOD_PREFIX.test(method))
		return { ok: false, reason: `方法 ${method} 不在只读白名单（须以 get/is/has/check/list/query/search/find/count 开头，或为 sys_Environment 只读方法）` };
	// 校验主调用括号配平，且调用后只允许 .属性 / [下标] 链
	const openIdx = stripped.indexOf('(', m[0].length - 1);
	let depth = 0;
	let closeIdx = -1;
	for (let i = openIdx; i < stripped.length; i++) {
		if (stripped[i] === '(') {
			depth++;
		}
		else if (stripped[i] === ')' && --depth === 0) {
			closeIdx = i;
			break;
		}
	}
	if (closeIdx < 0)
		return { ok: false, reason: '括号不配平' };
	const rest = stripped.slice(closeIdx + 1).trim();
	if (rest && !/^(?:\.[A-Z_$][\w$]*|\[\s*(?:\d+|''|"")\s*\])+$/i.test(rest))
		return { ok: false, reason: '只读模式只允许单条调用后接属性/下标访问' };
	return { ok: true, expr: code };
}

const SANITIZE_MAX_DEPTH = 6;
const SANITIZE_MAX_ARRAY = 200;
const SANITIZE_MAX_STRING = 20_000;
const SANITIZE_MAX_KEYS = 200;

function sanitize(value: any, depth = 0, ancestors = new Set<any>()): any {
	if (value === undefined)
		return { __type: 'undefined' };
	if (value === null)
		return null;
	const t = typeof value;
	if (t === 'string')
		return value.length > SANITIZE_MAX_STRING ? `${value.slice(0, SANITIZE_MAX_STRING)}…[truncated, total ${value.length} chars]` : value;
	if (t === 'number')
		return Number.isFinite(value) ? value : { __type: 'number', value: String(value) };
	if (t === 'boolean')
		return value;
	if (t === 'bigint')
		return { __type: 'bigint', value: String(value) };
	if (t === 'symbol')
		return { __type: 'symbol', value: String(value) };
	if (t === 'function')
		return { __type: 'function', name: value.name || undefined };
	if (typeof Blob !== 'undefined' && value instanceof Blob) {
		return compact({
			__file: true,
			name: (value as File).name,
			size: value.size,
			type: value.type || undefined,
			hint: 'File/Blob 不回传内容；需要文件请用 export_file，或在写模式下用 eda.sys_FileSystem.saveFile 本地保存',
		});
	}
	if (value instanceof Date)
		return { __type: 'Date', value: Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString() };
	if (value instanceof Error)
		return { __type: 'Error', name: value.name, message: value.message };
	if (depth >= SANITIZE_MAX_DEPTH)
		return { __truncated: true, reason: `depth > ${SANITIZE_MAX_DEPTH}` };
	if (ancestors.has(value))
		return { __circular: true };
	ancestors.add(value);
	try {
		if (Array.isArray(value)) {
			const out = value.slice(0, SANITIZE_MAX_ARRAY).map(v => sanitize(v, depth + 1, ancestors));
			if (value.length > SANITIZE_MAX_ARRAY)
				out.push({ __truncated: true, total: value.length, shown: SANITIZE_MAX_ARRAY });
			return out;
		}
		if (value instanceof Map) {
			const entries = [...value.entries()].slice(0, SANITIZE_MAX_ARRAY).map(([k, v]) => [sanitize(k, depth + 1, ancestors), sanitize(v, depth + 1, ancestors)]);
			return { __type: 'Map', size: value.size, entries };
		}
		if (value instanceof Set) {
			return { __type: 'Set', size: value.size, values: [...value.values()].slice(0, SANITIZE_MAX_ARRAY).map(v => sanitize(v, depth + 1, ancestors)) };
		}
		if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
			const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
			return { __type: value.constructor?.name ?? 'ArrayBuffer', byteLength: bytes.byteLength, preview: [...bytes.slice(0, 64)] };
		}
		const proto = Object.getPrototypeOf(value);
		const isPlain = proto === Object.prototype || proto === null;
		if (!isPlain) {
			// 类实例（EDA 图元等）：尝试提取 getState_* 无参方法，太重/失败则回类名+可枚举键
			const states: Record<string, any> = {};
			const seen = new Set<string>();
			let p = proto;
			while (p && p !== Object.prototype && Object.keys(states).length < 60) {
				for (const key of Object.getOwnPropertyNames(p)) {
					if (seen.has(key) || !key.startsWith('getState_'))
						continue;
					seen.add(key);
					try {
						const fn = value[key];
						if (typeof fn === 'function' && fn.length === 0) {
							const v = fn.call(value);
							if (v !== undefined && !(v && typeof v.then === 'function'))
								states[key.slice('getState_'.length)] = sanitize(v, depth + 1, ancestors);
						}
					}
					catch { /* 单个 getter 失败跳过 */ }
				}
				p = Object.getPrototypeOf(p);
			}
			if (Object.keys(states).length > 0)
				return { __class: value.constructor?.name, ...states };
			const keys = Object.keys(value);
			const out: Record<string, any> = { __class: value.constructor?.name ?? 'Object' };
			for (const k of keys.slice(0, SANITIZE_MAX_KEYS)) {
				try {
					out[k] = sanitize(value[k], depth + 1, ancestors);
				}
				catch (e) {
					out[k] = { __error: errMsg(e) };
				}
			}
			if (keys.length > SANITIZE_MAX_KEYS)
				out.__truncatedKeys = keys.length - SANITIZE_MAX_KEYS;
			return out;
		}
		const keys = Object.keys(value);
		const out: Record<string, any> = {};
		for (const k of keys.slice(0, SANITIZE_MAX_KEYS)) {
			try {
				out[k] = sanitize(value[k], depth + 1, ancestors);
			}
			catch (e) {
				out[k] = { __error: errMsg(e) };
			}
		}
		if (keys.length > SANITIZE_MAX_KEYS)
			out.__truncatedKeys = keys.length - SANITIZE_MAX_KEYS;
		return out;
	}
	finally {
		ancestors.delete(value);
	}
}

async function invoke(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const code = typeof args?.code === 'string' ? args.code : '';
	if (!code.trim())
		return fail('invoke 缺少 code 参数。', '传 { code: "eda.dmt_Project.getCurrentProjectInfo()" } 形式的 JS 代码。');
	if (code.length > INVOKE_MAX_CODE)
		return fail(`code 过长（${code.length} 字符，上限 ${INVOKE_MAX_CODE}）。`, '请拆小后分段执行。');
	const rawTimeout = typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) ? args.timeoutMs : INVOKE_DEFAULT_TIMEOUT_MS;
	const timeoutMs = Math.min(Math.max(Math.floor(rawTimeout), 1), INVOKE_MAX_TIMEOUT_MS);

	let fn: (edaArg: any) => Promise<any>;
	const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as any;
	if (!ctx.allowWrite) {
		const verdict = validateReadonlyInvoke(code);
		if (!verdict.ok) {
			return fail(`只读模式拒绝执行：${verdict.reason}。`, `只读白名单：单条 eda.<命名空间>.<get/is/has/check/list/query/search/find/count 开头方法>(...)。${WRITE_HINT}`, { allowWrite: false, rejected: true });
		}
		try {
			fn = new AsyncFunction('eda', `return (${verdict.expr});`);
		}
		catch (e) {
			return fail(`代码语法错误：${errMsg(e)}`, undefined, { allowWrite: false });
		}
	}
	else {
		try {
			// 先按表达式自动 return；语法错再按语句体执行（需显式 return 才有返回值）
			fn = new AsyncFunction('eda', `return (${code});`);
		}
		catch (e) {
			if (!(e instanceof SyntaxError))
				return fail(`代码编译失败：${errMsg(e)}`, undefined, { allowWrite: true });
			try {
				fn = new AsyncFunction('eda', code);
			}
			catch (e2) {
				return fail(`代码语法错误：${errMsg(e2)}`, '表达式可直接写；多语句请写语句体并显式 return 结果。', { allowWrite: true });
			}
		}
	}

	const startedAt = Date.now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const execution: Promise<any> = Promise.resolve().then(() => fn(eda));
		void execution.catch(() => undefined); // 超时后迟到的拒绝不产生 unhandled rejection
		const result = await Promise.race([
			execution,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(new Error(`invoke 超时（${timeoutMs}ms）`)), timeoutMs);
			}),
		]);
		return { ok: true, allowWrite: !!ctx.allowWrite, elapsedMs: Date.now() - startedAt, result: sanitize(result) };
	}
	catch (e) {
		const timedOut = e instanceof Error && e.message.startsWith('invoke 超时');
		return fail(errMsg(e), timedOut ? '超时只是不再等待结果，无法取消已启动的副作用；请先确认工程状态再决定是否重试。' : undefined, {
			allowWrite: !!ctx.allowWrite,
			elapsedMs: Date.now() - startedAt,
			...(timedOut ? { timedOut: true, timeoutMs } : {}),
		});
	}
	finally {
		if (timer !== undefined)
			clearTimeout(timer);
	}
}

/* ------------------------------------------------------------------ */
/* session_list / session_open / document_open（导航，只读可用）        */
/* ------------------------------------------------------------------ */

function summarizePage(p: any): any {
	return compact({
		uuid: pick(() => p.uuid),
		name: pick(() => p.name),
		parentSchematicUuid: pick(() => p.parentSchematicUuid),
	});
}

function summarizeSchematic(s: any): any {
	return compact({
		uuid: pick(() => s.uuid),
		name: pick(() => s.name),
		parentBoardName: pick(() => s.parentBoardName),
		parentProjectUuid: pick(() => s.parentProjectUuid),
		pages: pick(() => (Array.isArray(s.page) ? s.page.map(summarizePage) : undefined)),
	});
}

function summarizePcb(p: any): any {
	return compact({
		uuid: pick(() => p.uuid),
		name: pick(() => p.name),
		parentBoardName: pick(() => p.parentBoardName),
		parentProjectUuid: pick(() => p.parentProjectUuid),
	});
}

function summarizeBoard(b: any): any {
	return compact({
		name: pick(() => b.name),
		parentProjectUuid: pick(() => b.parentProjectUuid),
		schematic: pick(() => (b.schematic ? summarizeSchematic(b.schematic) : undefined)),
		pcb: pick(() => (b.pcb ? summarizePcb(b.pcb) : undefined)),
	});
}

function summarizeSplitTree(node: any, depth = 0): any {
	if (!node || typeof node !== 'object' || depth > 6)
		return undefined;
	return compact({
		id: pick(() => node.id),
		fatherId: pick(() => node.fatherId),
		direction: pick(() => node.direction),
		tabs: pick(() => (Array.isArray(node.tabs)
			? node.tabs.map((t: any) => compact({
					title: pick(() => t.title),
					tabId: pick(() => t.tabId),
					documentType: pick(() => t.documentType),
					documentTypeName: pick(() => DOC_TYPE_NAMES[t.documentType as number]),
				}))
			: undefined)),
		children: pick(() => (Array.isArray(node.children)
			? node.children.map((c: any) => summarizeSplitTree(c, depth + 1)).filter(Boolean)
			: undefined)),
	});
}

function collectSplitIds(node: any, out: string[] = [], depth = 0): string[] {
	if (!node || typeof node !== 'object' || depth > 6 || out.length >= 20)
		return out;
	if (typeof node.id === 'string')
		out.push(node.id);
	if (Array.isArray(node.children)) {
		for (const c of node.children)
			collectSplitIds(c, out, depth + 1);
	}
	return out;
}

async function sessionList(): Promise<any> {
	const info = await projectInfo().catch((e: unknown) => ({ error: errMsg(e) }));
	const [boards, schematics, pages, pcbs, tree, allProjects] = await Promise.all([
		tryAsync(() => eda.dmt_Board.getAllBoardsInfo()),
		tryAsync(() => eda.dmt_Schematic.getAllSchematicsInfo()),
		tryAsync(() => eda.dmt_Schematic.getAllSchematicPagesInfo()),
		tryAsync(() => eda.dmt_Pcb.getAllPcbsInfo()),
		tryAsync(() => eda.dmt_EditorControl.getSplitScreenTree()),
		tryAsync(() => eda.dmt_Project.getAllProjectsUuid()),
	]);
	const listOrError = (r: { value: any } | { error: string }, summarize: (x: any) => any): any =>
		'error' in r ? { error: r.error } : (Array.isArray(r.value) ? r.value.map(summarize) : []);
	let tabs: any;
	if ('error' in tree) {
		tabs = { error: tree.error };
	}
	else if (!tree.value) {
		tabs = { note: 'getSplitScreenTree 未返回分屏树（可能无打开的文档）' };
	}
	else {
		const splitIds = collectSplitIds(tree.value);
		const bySplit: Record<string, any> = {};
		for (const id of splitIds) {
			const r = await tryAsync(() => eda.dmt_EditorControl.getTabsBySplitScreenId(id));
			bySplit[id] = 'error' in r
				? { error: r.error }
				: (Array.isArray(r.value)
						? r.value.map((t: any) => compact({
								title: pick(() => t.title),
								tabId: pick(() => t.tabId),
								documentType: pick(() => t.documentType),
								documentTypeName: pick(() => DOC_TYPE_NAMES[t.documentType as number]),
							}))
						: []);
		}
		tabs = compact({ splitScreenTree: summarizeSplitTree(tree.value), tabsBySplitScreenId: bySplit });
	}
	const projectUuids = 'error' in allProjects
		? { error: allProjects.error, note: 'getAllProjectsUuid 失败，全部工程列表不可用' }
		: {
				total: Array.isArray(allProjects.value) ? allProjects.value.length : 0,
				uuids: Array.isArray(allProjects.value) ? allProjects.value.slice(0, 100) : [],
				truncated: Array.isArray(allProjects.value) && allProjects.value.length > 100,
			};
	return {
		ok: true,
		currentProject: info?.project ?? null,
		currentDocument: info?.document ?? null,
		boards: listOrError(boards, summarizeBoard),
		schematics: listOrError(schematics, summarizeSchematic),
		schematicPages: listOrError(pages, summarizePage),
		pcbs: listOrError(pcbs, summarizePcb),
		editor: tabs,
		allProjects: projectUuids,
		note: '网页版 EDA 为单窗口单会话；多窗口 session 列表是桌面 CLI 专属能力，本工具回当前窗口的工程文档树与编辑器 tabs。',
	};
}

async function openDocumentByUuid(documentUuid: string): Promise<any> {
	const r = await tryAsync(() => eda.dmt_EditorControl.openDocument(documentUuid));
	if ('error' in r)
		return fail(`打开文档失败：${r.error}`, '请用 session_list 核对 documentUuid 是否属于当前工程。', { documentUuid });
	if (!r.value)
		return fail('打开文档未成功（openDocument 未返回 tabId）。', '请用 session_list 核对 documentUuid 是否属于当前工程，或先 session_open 打开所属工程。', { documentUuid });
	return { ok: true, documentUuid, tabId: r.value };
}

async function sessionOpen(args: ToolArgs): Promise<any> {
	const projectUuid = strArg(args, 'projectUuid');
	const documentUuid = strArg(args, 'documentUuid');
	if (!projectUuid && !documentUuid)
		return fail('session_open 至少需要 projectUuid 或 documentUuid 之一。', '先用 session_list 拿到工程/文档 uuid 再调用；本工具只导航打开，不改内容，只读模式可用。');
	const result: Record<string, any> = { ok: true };
	if (projectUuid) {
		const opened = await tryAsync(() => eda.dmt_Project.openProject(projectUuid));
		if ('error' in opened || opened.value !== true) {
			return fail(`打开工程失败${'error' in opened ? `：${opened.error}` : '（openProject 返回 false）'}。`, '请用 session_list 核对 projectUuid。', { projectUuid });
		}
		result.projectUuid = projectUuid;
		result.projectOpened = true;
		const ready = await tryAsync(() => eda.dmt_Project.waitForReady(projectUuid));
		result.projectReady = 'value' in ready ? ready.value : undefined;
		if ('error' in ready)
			result.readyNote = `waitForReady 失败：${ready.error}（工程已打开，文档树可能仍在刷新）`;
	}
	if (documentUuid) {
		const doc = await openDocumentByUuid(documentUuid);
		if (!doc.ok)
			return { ...doc, ...(projectUuid ? { projectUuid, projectOpened: true } : {}) };
		result.documentUuid = documentUuid;
		result.tabId = doc.tabId;
	}
	return compact(result);
}

async function documentOpen(args: ToolArgs): Promise<any> {
	const documentUuid = strArg(args, 'documentUuid');
	if (!documentUuid)
		return fail('document_open 缺少 documentUuid。', '先用 session_list 拿到文档 uuid；本工具只导航打开，不改内容，只读模式可用。');
	return openDocumentByUuid(documentUuid);
}

/* ------------------------------------------------------------------ */
/* project_create / document_create（需写开关）                         */
/* ------------------------------------------------------------------ */

async function projectCreate(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '创建工程');
	if (denied)
		return denied;
	const name = strArg(args, 'name');
	if (!name)
		return fail('project_create 缺少 name（工程显示名）。', '传 { name, projectName?, description? }。');
	const projectName = strArg(args, 'projectName');
	const description = strArg(args, 'description');
	const created = await tryAsync(() => eda.dmt_Project.createProject(name, projectName, undefined, undefined, description));
	if ('error' in created)
		return fail(`创建工程失败：${created.error}`);
	if (!created.value)
		return fail('创建工程未成功（createProject 未返回 uuid）。', '可能名称冲突或账号权限不足，请在 EDA 里确认后重试。');
	const uuid = created.value;
	const warnings: string[] = [];
	const ready = await tryAsync(() => eda.dmt_Project.waitForReady(uuid));
	if ('error' in ready)
		warnings.push(`waitForReady 失败：${ready.error}`);
	const opened = await tryAsync(() => eda.dmt_Project.openProject(uuid));
	const projectOpened = 'value' in opened && opened.value === true;
	if (!projectOpened)
		warnings.push(`工程已创建但打开失败${'error' in opened ? `：${opened.error}` : ''}，可用 session_open 打开`);
	return compact({ ok: true, uuid, name, projectName, projectOpened, warnings: warnings.length ? warnings : undefined });
}

async function documentCreate(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '创建文档');
	if (denied)
		return denied;
	const kind = strArg(args, 'kind');
	const boardName = strArg(args, 'boardName');
	let schematicUuid = strArg(args, 'schematicUuid');
	const pcbUuid = strArg(args, 'pcbUuid');
	let created: { value: string | undefined } | { error: string };
	switch (kind) {
		case 'schematic':
			created = await tryAsync(() => eda.dmt_Schematic.createSchematic(boardName));
			break;
		case 'schematic_page': {
			if (!schematicUuid) {
				const current = await tryAsync(() => eda.dmt_Schematic.getCurrentSchematicInfo());
				schematicUuid = 'value' in current ? pick(() => current.value?.uuid) : undefined;
			}
			if (!schematicUuid)
				return fail('document_create schematic_page 需要 schematicUuid（当前也未打开原理图）。', '先用 session_list 拿到原理图 uuid，或先打开原理图再创建页。');
			created = await tryAsync(() => eda.dmt_Schematic.createSchematicPage(schematicUuid!));
			break;
		}
		case 'pcb':
			created = await tryAsync(() => eda.dmt_Pcb.createPcb(boardName));
			break;
		case 'board':
			created = await tryAsync(() => eda.dmt_Board.createBoard(schematicUuid, pcbUuid));
			break;
		default:
			return fail(`document_create kind 不合法：${String(args?.kind)}。`, 'kind 须为 schematic | schematic_page | pcb | board。');
	}
	if ('error' in created)
		return fail(`创建文档失败：${created.error}`, '请确认当前已打开工程（session_list / session_open）。', { kind });
	if (!created.value)
		return fail('创建文档未成功（create* 未返回 uuid）。', '请确认当前已打开工程，且 boardName/schematicUuid 正确。', { kind });
	const uuid = created.value;
	const warnings: string[] = [];
	await tryAsync(() => eda.dmt_Project.waitForReady());
	const opened = await tryAsync(() => eda.dmt_EditorControl.openDocument(uuid));
	const tabId = 'value' in opened ? opened.value : undefined;
	if (!tabId)
		warnings.push(`文档已创建但自动打开未成功${'error' in opened ? `：${opened.error}` : ''}，可用 document_open / session_list 确认`);
	return compact({
		ok: true,
		kind,
		uuid,
		...(kind === 'board' ? { note: 'board 的返回值可能是板名而非文档 uuid，以 session_list 的 boards 为准' } : {}),
		tabId,
		warnings: warnings.length ? warnings : undefined,
	});
}

/* ------------------------------------------------------------------ */
/* export_file（只读生成，开关关闭可用）                                */
/* ------------------------------------------------------------------ */

const EXPORT_MAX_BASE64_BYTES = 3 * 1024 * 1024;

interface ExportDef {
	doc: 'pcb' | 'sch';
	label: string;
	fileTypes?: string[];
	run: (fileName?: string, fileType?: string) => Promise<File | undefined>;
}

const EXPORT_DEFS: Record<string, ExportDef> = {
	gerber: { doc: 'pcb', label: 'Gerber', run: fileName => eda.pcb_ManufactureData.getGerberFile(fileName) },
	bom_pcb: { doc: 'pcb', label: 'PCB BOM', fileTypes: ['xlsx', 'csv'], run: (f, t) => eda.pcb_ManufactureData.getBomFile(f, t as any) },
	bom_sch: { doc: 'sch', label: '原理图 BOM', fileTypes: ['xlsx', 'csv'], run: (f, t) => eda.sch_ManufactureData.getBomFile(f, t as any) },
	pick_place: { doc: 'pcb', label: '贴片坐标（Pick and Place）', fileTypes: ['xlsx', 'csv'], run: (f, t) => eda.pcb_ManufactureData.getPickAndPlaceFile(f, t as any) },
	netlist_pcb: { doc: 'pcb', label: 'PCB 网表', run: fileName => eda.pcb_ManufactureData.getNetlistFile(fileName) },
	netlist_sch: { doc: 'sch', label: '原理图网表', run: fileName => eda.sch_ManufactureData.getNetlistFile(fileName) },
	pdf_pcb: { doc: 'pcb', label: 'PCB PDF', run: fileName => eda.pcb_ManufactureData.getPdfFile(fileName) },
	pdf_sch: { doc: 'sch', label: '原理图 PDF', run: fileName => eda.sch_ManufactureData.getPdfFile(fileName) },
	png_pcb: { doc: 'pcb', label: 'PCB PNG', run: fileName => eda.pcb_ManufactureData.getPngFile(fileName) },
	png_sch: { doc: 'sch', label: '原理图 PNG', run: fileName => eda.sch_ManufactureData.getPngFile(fileName) },
	step: { doc: 'pcb', label: '3D STEP', fileTypes: ['step', 'obj'], run: (f, t) => eda.pcb_ManufactureData.get3DFile(f, (t ?? 'step') as any) },
	manufacture: { doc: 'pcb', label: '制造数据包', run: () => eda.pcb_ManufactureData.getManufactureData() },
};

async function fileToBase64(file: File): Promise<string> {
	const buf = new Uint8Array(await file.arrayBuffer());
	// eslint-disable-next-line node/prefer-global/buffer -- EDA 浏览器环境无 Buffer，仅 Node mock 时兜底
	const nodeBuffer = (globalThis as any).Buffer;
	if (typeof btoa !== 'function' && nodeBuffer)
		return nodeBuffer.from(buf).toString('base64');
	let binary = '';
	const CHUNK = 0x8000;
	for (let i = 0; i < buf.length; i += CHUNK)
		binary += String.fromCharCode(...buf.subarray(i, i + CHUNK));
	return btoa(binary);
}

async function exportFile(args: ToolArgs): Promise<any> {
	const kind = strArg(args, 'kind');
	const def = kind ? EXPORT_DEFS[kind] : undefined;
	if (!kind || !def)
		return fail(`export_file kind 不合法：${String(args?.kind)}。`, `kind 须为 ${Object.keys(EXPORT_DEFS).join(' | ')}。`);
	const fileName = strArg(args, 'fileName');
	const fileType = strArg(args, 'fileType')?.toLowerCase();
	if (fileType && def.fileTypes && !def.fileTypes.includes(fileType))
		return fail(`export_file ${kind} 的 fileType 不合法：${fileType}。`, `可选：${def.fileTypes.join(' | ')}。`, { kind });
	const doc = await currentDoc();
	const wantType = def.doc === 'pcb' ? DOC_TYPE_PCB : DOC_TYPE_SCHEMATIC_PAGE;
	if (doc.documentType !== undefined && doc.documentType !== wantType) {
		return {
			...wrongDoc(doc, def.doc === 'pcb' ? 'isPcb' : 'isSchematic', `导出${def.label}需要当前打开${def.doc === 'pcb' ? ' PCB 文档' : '原理图页'}，请先用 session_list 找 uuid 再 document_open 打开`),
			ok: false,
			kind,
			exported: false,
		};
	}
	const r = await tryAsync(() => def.run(fileName, fileType));
	if ('error' in r) {
		return fail(`导出${def.label}失败：${r.error}`, `请确认当前打开的是${def.doc === 'pcb' ? ' PCB 文档' : '原理图页'}（session_list 核对），且工程数据完整。`, { kind, exported: false });
	}
	const file = r.value;
	if (!file)
		return fail(`导出${def.label}未生成文件（API 返回空）。`, `请确认当前打开的是${def.doc === 'pcb' ? ' PCB 文档' : '原理图页'}，且工程非空。`, { kind, exported: false });
	const meta = compact({ kind, exported: true, fileName: file.name, size: file.size, type: file.type || undefined });
	if (file.size > EXPORT_MAX_BASE64_BYTES) {
		return {
			ok: true,
			...meta,
			base64Omitted: true,
			hint: `文件 ${file.size} 字节超过 3MB 回传上限，未回 base64。改用 invoke（需写开关）在本地保存：const f = await eda.pcb_ManufactureData.getManufactureData(); await eda.sys_FileSystem.saveFile(f);（按 kind 换对应 get*File 方法）`,
		};
	}
	try {
		return { ok: true, ...meta, base64: await fileToBase64(file) };
	}
	catch (e) {
		return fail(`文件已生成但转 base64 失败：${errMsg(e)}`, '可改用 invoke + eda.sys_FileSystem.saveFile 本地保存。', { kind, exported: true, fileName: file.name, size: file.size });
	}
}

/* ------------------------------------------------------------------ */
/* order_open（需写开关；只生成下单页 URL，绝不下单/付款）              */
/* ------------------------------------------------------------------ */

async function orderOpen(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '打开下单页');
	if (denied)
		return denied;
	const kind = strArg(args, 'kind');
	let source = strArg(args, 'source')?.toLowerCase();
	if (source && source !== 'pcb' && source !== 'sch')
		return fail(`order_open source 不合法：${source}。`, 'source 须为 pcb | sch（components/smt 才可二选一）。');
	if (!source && (kind === 'components' || kind === 'smt')) {
		const doc = await currentDoc();
		source = doc.documentType === DOC_TYPE_SCHEMATIC_PAGE ? 'sch' : 'pcb';
	}
	let run: (() => Promise<string | undefined>) | undefined;
	switch (kind) {
		case 'pcb':
			if (source === 'sch')
				return fail('order_open kind=pcb 只能来自 PCB。', '请打开 PCB 文档后重试，或改 kind。');
			source = 'pcb';
			run = () => eda.pcb_ManufactureData.getPcbOrderUrl();
			break;
		case 'components':
			run = source === 'sch'
				? () => eda.sch_ManufactureData.getComponentsOrderUrl()
				: () => eda.pcb_ManufactureData.getComponentsOrderUrl();
			break;
		case 'smt':
			run = source === 'sch'
				? () => eda.sch_ManufactureData.getSmtComponentsOrderUrl()
				: () => eda.pcb_ManufactureData.getSmtComponentsOrderUrl();
			break;
		case '3d_shell':
			if (source === 'sch')
				return fail('order_open kind=3d_shell 只能来自 PCB。', '请打开 PCB 文档后重试。');
			source = 'pcb';
			run = () => eda.pcb_ManufactureData.get3DShellOrderUrl();
			break;
		case 'layout':
			if (source === 'sch')
				return fail('order_open kind=layout 只能来自 PCB。', '请打开 PCB 文档后重试。');
			source = 'pcb';
			run = () => eda.pcb_ManufactureData.getLayoutOrderUrl();
			break;
		default:
			return fail(`order_open kind 不合法：${String(args?.kind)}。`, 'kind 须为 pcb | components | smt | 3d_shell | layout。');
	}
	const r = await tryAsync(run);
	if ('error' in r)
		return fail(`生成下单页 URL 失败：${r.error}`, '请确认当前打开了对应文档（session_list 核对）。', { kind, source });
	if (!r.value)
		return fail('生成下单页 URL 未成功（API 返回空）。', '请确认当前打开了对应文档且工程数据完整。', { kind, source });
	return {
		ok: true,
		kind,
		source,
		url: r.value,
		note: '仅生成下单页 URL，未调用任何 place*Order、未下单、未付款；请用户本人打开链接核对后确认下单。',
	};
}


/* ------------------------------------------------------------------ */
/* 写工程工具（v0.3.0）：原理图/PCB 图元增删改、库搜索、保存同步      */
/* 全部写工具经 requireWrite 门控（写开关默认关）；library_search 只读 */
/* ------------------------------------------------------------------ */

function numArg(args: ToolArgs, key: string, def?: number): number | undefined {
	const v = args?.[key];
	return typeof v === 'number' && Number.isFinite(v) ? v : def;
}

function pointsArg(args: ToolArgs): Array<[number, number]> | null {
	const raw = args?.points ?? args?.line;
	if (!Array.isArray(raw) || raw.length < 2)
		return null;
	const pts: Array<[number, number]> = [];
	for (const p of raw) {
		if (Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number')
			pts.push([p[0], p[1]]);
		else if (p && typeof p.x === 'number' && typeof p.y === 'number')
			pts.push([p.x, p.y]);
		else
			return null;
	}
	return pts;
}

function primSummary(p: any): any {
	if (!p || typeof p !== 'object')
		return p ?? null;
	return compact({
		primitiveId: pick(() => p.getState_PrimitiveId()),
		primitiveType: pick(() => p.getState_PrimitiveType()),
		designator: pick(() => p.getState_Designator()),
		name: pick(() => p.getState_Name()),
		net: pick(() => p.getState_Net()),
		layer: pick(() => p.getState_Layer()),
		x: pick(() => p.getState_X()),
		y: pick(() => p.getState_Y()),
		rotation: pick(() => p.getState_Rotation()),
	});
}

const LAYER_ALIASES: Record<string, number> = {
	top: 1, bottom: 2, top_silkscreen: 3, bottom_silkscreen: 4,
	top_solder_mask: 5, bottom_solder_mask: 6, board_outline: 11, multi: 12, document: 13,
	inner1: 15, inner2: 16, inner3: 17, inner4: 18, inner5: 19, inner6: 20,
};

function layerArg(args: ToolArgs, def = 1): number {
	const v = args?.layer;
	if (typeof v === 'number' && Number.isFinite(v))
		return v;
	if (typeof v === 'string') {
		const k = v.toLowerCase().replace(/[\s-]/g, '_');
		if (LAYER_ALIASES[k] !== undefined)
			return LAYER_ALIASES[k];
		const n = Number(v);
		if (Number.isFinite(n))
			return n;
	}
	return def;
}

async function requireDocType(want: number, label: string): Promise<any | null> {
	const doc = await currentDoc();
	if (doc.documentType !== undefined && doc.documentType !== want)
		return { ...wrongDoc(doc, want === DOC_TYPE_PCB ? 'isPcb' : 'isSchematic', `当前文档不是${label}，请先用 session_list 找 uuid 再 document_open 打开${label}`), ok: false };
	return null;
}

async function librarySearch(args: ToolArgs): Promise<any> {
	const kind = strArg(args, 'kind') ?? 'device';
	const key = strArg(args, 'key') ?? strArg(args, 'keyword');
	if (!key)
		return fail('library_search 缺少 key（搜索关键词，如 10k / STM32 / C25804）。');
	const limit = Math.min(Math.max(Math.floor(numArg(args, 'limit', 20)!), 1), 50);
	const ns = kind === 'footprint' ? eda.lib_Footprint : kind === 'symbol' ? eda.lib_Symbol : eda.lib_Device;
	const r = await tryAsync(() => (ns as any).search(key, strArg(args, 'libraryUuid'), undefined, undefined, limit, 1));
	if ('error' in r)
		return fail(`库搜索失败：${r.error}`, '换个关键词试试，或用 doc_api 查 lib_Device.search 签名。', { kind, key });
	const items = (Array.isArray(r.value) ? r.value : []).slice(0, limit).map((it: any) => compact({
		uuid: pick(() => it.uuid),
		libraryUuid: pick(() => it.libraryUuid),
		name: pick(() => it.name),
		footprintName: pick(() => it.footprintName ?? it.footprint?.name),
		symbolName: pick(() => it.symbolName ?? it.symbol?.name),
		manufacturer: pick(() => it.manufacturer),
		manufacturerId: pick(() => it.manufacturerId),
		supplierId: pick(() => it.supplierId),
		description: pick(() => it.description),
	}));
	return { ok: true, kind, key, count: items.length, items, hint: '把 uuid+libraryUuid 传给 sch_place_component / pcb_place_component 放置，或传 searchKey 让放置工具自动搜第一个。' };
}

/** 解析要放的库器件：给了 uuid 直接用 ref；给了 searchKey 搜第一个 */
async function resolveLibraryItem(args: ToolArgs, kind: 'device' | 'footprint' | 'symbol'): Promise<{ item: any } | { error: any }> {
	const uuid = strArg(args, 'uuid') ?? strArg(args, 'deviceUuid') ?? strArg(args, 'footprintUuid') ?? strArg(args, 'symbolUuid');
	const libraryUuid = strArg(args, 'libraryUuid');
	if (uuid)
		return { item: compact({ uuid, libraryUuid }) };
	const searchKey = strArg(args, 'searchKey') ?? strArg(args, 'key');
	if (!searchKey)
		return { error: fail('缺少器件标识：传 uuid(+libraryUuid)，或 searchKey 让工具先库搜索。', '先用 library_search 找器件。') };
	const found = await librarySearch({ kind, key: searchKey, limit: 5, libraryUuid });
	if (!found.ok || !found.items?.length)
		return { error: fail(`库搜索「${searchKey}」无结果，无法放置。`, '换关键词或先 library_search 确认。', { searchKey }) };
	const first = found.items[0];
	return { item: compact({ uuid: first.uuid, libraryUuid: first.libraryUuid }) };
}

async function schPlaceComponent(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '原理图放器件');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_SCHEMATIC_PAGE, '原理图页');
	if (wrong)
		return wrong;
	const x = numArg(args, 'x', 0)!;
	const y = numArg(args, 'y', 0)!;
	const rotation = numArg(args, 'rotation', 0)!;
	const mirror = !!args?.mirror;
	const kind = strArg(args, 'kind') ?? 'component';
	let created: { value: any } | { error: string };
	if (kind === 'net_flag' || kind === 'netflag') {
		const identification = strArg(args, 'identification') ?? 'Power';
		const net = strArg(args, 'net');
		if (!net)
			return fail('sch_place_component net_flag 需要 net（网络名，如 VCC/GND）。');
		created = await tryAsync(() => eda.sch_PrimitiveComponent.createNetFlag(identification as any, net, x, y, rotation, mirror));
	}
	else if (kind === 'net_port' || kind === 'off_page') {
		const direction = strArg(args, 'direction') ?? 'BI';
		const net = strArg(args, 'net');
		if (!net)
			return fail('sch_place_component net_port 需要 net（网络名）。');
		created = await tryAsync(() => kind === 'off_page'
			? eda.sch_PrimitiveComponent.createOffPageConnector(direction as any, net, x, y, rotation, mirror)
			: eda.sch_PrimitiveComponent.createNetPort(direction as any, net, x, y, rotation, mirror));
	}
	else if (kind === 'short_circuit') {
		created = await tryAsync(() => eda.sch_PrimitiveComponent.createShortCircuitFlag(x, y, rotation, mirror));
	}
	else {
		const resolved = await resolveLibraryItem(args, kind === 'symbol' ? 'symbol' : 'device');
		if ('error' in resolved)
			return resolved.error;
		created = await tryAsync(() => eda.sch_PrimitiveComponent.create(
			resolved.item, x, y, strArg(args, 'subPartName'), rotation, mirror,
			args?.addIntoBom !== false, args?.addIntoPcb !== false,
		));
	}
	if ('error' in created)
		return fail(`原理图放器件失败：${created.error}`, '确认当前打开原理图页、器件 uuid 有效（library_search 核对）。', { kind });
	if (!created.value)
		return fail('原理图放器件未成功（API 返回空）。', '确认当前打开原理图页、器件 uuid 有效。', { kind });
	let comp: any = created.value;
	const warnings: string[] = [];
	const designator = strArg(args, 'designator');
	const value = args?.value !== undefined ? String(args.value) : undefined;
	if (designator || value) {
		const prop: Record<string, any> = {};
		if (designator)
			prop.designator = designator;
		if (value)
			prop.otherProperty = { Value: value };
		const mod = await tryAsync(() => eda.sch_PrimitiveComponent.modify(comp.getState_PrimitiveId(), prop as any));
		if ('value' in mod && mod.value)
			comp = mod.value;
		else
			warnings.push('器件已放，但改位号/值未成功，可用 sch_modify 再改');
	}
	return compact({ ok: true, kind, component: primSummary(comp), warnings: warnings.length ? warnings : undefined });
}

async function schWire(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '原理图连线');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_SCHEMATIC_PAGE, '原理图页');
	if (wrong)
		return wrong;
	const pts = pointsArg(args);
	if (!pts)
		return fail('sch_wire 需要 points：[[x,y],[x,y],...] 至少两点（原理图坐标单位 10mil 网格常用）。');
	const line = pts.flat();
	const r = await tryAsync(() => eda.sch_PrimitiveWire.create(line, strArg(args, 'net'), undefined, numArg(args, 'lineWidth') ?? null, null));
	if ('error' in r)
		return fail(`原理图连线失败：${r.error}`);
	if (!r.value)
		return fail('原理图连线未成功（API 返回空）。');
	return { ok: true, wire: primSummary(r.value), net: strArg(args, 'net'), points: pts };
}

async function schText(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '原理图放文本');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_SCHEMATIC_PAGE, '原理图页');
	if (wrong)
		return wrong;
	const content = strArg(args, 'content') ?? strArg(args, 'text');
	if (!content)
		return fail('sch_text 缺少 content。');
	const r = await tryAsync(() => eda.sch_PrimitiveText.create(numArg(args, 'x', 0)!, numArg(args, 'y', 0)!, content, numArg(args, 'rotation', 0)!));
	if ('error' in r)
		return fail(`原理图放文本失败：${r.error}`);
	if (!r.value)
		return fail('原理图放文本未成功（API 返回空）。');
	return { ok: true, text: primSummary(r.value), content };
}

const SCH_KINDS: Record<string, () => any> = {
	component: () => eda.sch_PrimitiveComponent,
	wire: () => eda.sch_PrimitiveWire,
	text: () => eda.sch_PrimitiveText,
	bus: () => eda.sch_PrimitiveBus,
	rectangle: () => eda.sch_PrimitiveRectangle,
	circle: () => eda.sch_PrimitiveCircle,
	polygon: () => eda.sch_PrimitivePolygon,
	arc: () => eda.sch_PrimitiveArc,
	pin: () => eda.sch_PrimitivePin,
};

const PCB_KINDS: Record<string, () => any> = {
	component: () => eda.pcb_PrimitiveComponent,
	line: () => eda.pcb_PrimitiveLine,
	arc: () => eda.pcb_PrimitiveArc,
	via: () => eda.pcb_PrimitiveVia,
	pour: () => eda.pcb_PrimitivePour,
	pad: () => eda.pcb_PrimitivePad,
	string: () => eda.pcb_PrimitiveString,
	fill: () => eda.pcb_PrimitiveFill,
	region: () => eda.pcb_PrimitiveRegion,
	polyline: () => eda.pcb_PrimitivePolyline,
};

async function primitiveModify(args: ToolArgs, ctx: ToolContext, side: 'sch' | 'pcb'): Promise<any> {
	const denied = requireWrite(ctx, side === 'sch' ? '原理图改图元' : 'PCB 改图元');
	if (denied)
		return denied;
	const wrong = await requireDocType(side === 'sch' ? DOC_TYPE_SCHEMATIC_PAGE : DOC_TYPE_PCB, side === 'sch' ? '原理图页' : 'PCB');
	if (wrong)
		return wrong;
	const kind = strArg(args, 'kind') ?? 'component';
	const ns = (side === 'sch' ? SCH_KINDS : PCB_KINDS)[kind]?.();
	if (!ns)
		return fail(`${side}_modify kind 不合法：${kind}。`, `kind 须为 ${Object.keys(side === 'sch' ? SCH_KINDS : PCB_KINDS).join(' | ')}。`);
	const primitiveId = strArg(args, 'primitiveId');
	if (!primitiveId)
		return fail(`${side}_modify 缺少 primitiveId。`, side === 'sch' ? '先用 schematic_components 拿 primitiveId。' : '先用 pcb_info 拿 primitiveId。');
	const property = (args?.property && typeof args.property === 'object') ? args.property : null;
	if (!property || Object.keys(property).length === 0)
		return fail(`${side}_modify 缺少 property 对象。`, '如 { x, y, rotation, designator, net, layer, lineWidth, otherProperty:{Value:"10k"} }，字段以 doc_api 对应 ModifyOptions 为准。');
	const r = await tryAsync(() => ns.modify(primitiveId, property));
	if ('error' in r)
		return fail(`改图元失败：${r.error}`, '核对 primitiveId 与 property 字段（doc_api 查 ModifyOptions）。', { kind, primitiveId });
	if (!r.value)
		return fail('改图元未成功（API 返回空），primitiveId 可能不存在。', undefined, { kind, primitiveId });
	return { ok: true, kind, primitive: primSummary(r.value) };
}

async function primitiveDelete(args: ToolArgs, ctx: ToolContext, side: 'sch' | 'pcb'): Promise<any> {
	const denied = requireWrite(ctx, side === 'sch' ? '原理图删图元' : 'PCB 删图元');
	if (denied)
		return denied;
	const wrong = await requireDocType(side === 'sch' ? DOC_TYPE_SCHEMATIC_PAGE : DOC_TYPE_PCB, side === 'sch' ? '原理图页' : 'PCB');
	if (wrong)
		return wrong;
	const kind = strArg(args, 'kind') ?? 'component';
	const ns = (side === 'sch' ? SCH_KINDS : PCB_KINDS)[kind]?.();
	if (!ns)
		return fail(`${side}_delete kind 不合法：${kind}。`, `kind 须为 ${Object.keys(side === 'sch' ? SCH_KINDS : PCB_KINDS).join(' | ')}。`);
	const ids = Array.isArray(args?.primitiveIds) ? args.primitiveIds.filter((x: any) => typeof x === 'string') : (strArg(args, 'primitiveId') ? [strArg(args, 'primitiveId')] : []);
	if (!ids.length)
		return fail(`${side}_delete 缺少 primitiveId / primitiveIds。`);
	const r = await tryAsync(() => ns.delete(ids));
	if ('error' in r)
		return fail(`删图元失败：${r.error}`, undefined, { kind, primitiveIds: ids });
	return { ok: r.value !== false, kind, deleted: ids, result: r.value };
}

async function pcbPlaceComponent(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, 'PCB 放封装');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_PCB, 'PCB');
	if (wrong)
		return wrong;
	const kind = strArg(args, 'kind') ?? 'footprint';
	const resolved = await resolveLibraryItem(args, kind === 'device' ? 'device' : 'footprint');
	if ('error' in resolved)
		return resolved.error;
	const r = await tryAsync(() => (eda.pcb_PrimitiveComponent.create as any)(
		resolved.item, layerArg(args, 1), numArg(args, 'x', 0)!, numArg(args, 'y', 0)!, numArg(args, 'rotation', 0)!,
	));
	if ('error' in r)
		return fail(`PCB 放封装失败：${r.error}`, '确认当前打开 PCB、封装 uuid 有效（library_search kind=footprint 核对）。');
	if (!r.value)
		return fail('PCB 放封装未成功（API 返回空）。');
	let comp: any = r.value;
	const designator = strArg(args, 'designator');
	if (designator) {
		const mod = await tryAsync(() => eda.pcb_PrimitiveComponent.modify(comp.getState_PrimitiveId(), { designator } as any));
		if ('value' in mod && mod.value)
			comp = mod.value;
	}
	return { ok: true, component: primSummary(comp) };
}

async function pcbTrack(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, 'PCB 布线');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_PCB, 'PCB');
	if (wrong)
		return wrong;
	const net = strArg(args, 'net') ?? '';
	const layer = layerArg(args, 1);
	const width = numArg(args, 'lineWidth') ?? numArg(args, 'width');
	let pts = pointsArg(args);
	if (!pts && typeof args?.startX === 'number' && typeof args?.endX === 'number')
		pts = [[args.startX, args.startY ?? 0], [args.endX, args.endY ?? 0]];
	if (!pts)
		return fail('pcb_track 需要 points [[x,y],...]（mil）或 startX/startY/endX/endY。');
	const segments: any[] = [];
	for (let i = 0; i + 1 < pts.length; i++) {
		const [sx, sy] = pts[i];
		const [ex, ey] = pts[i + 1];
		const r = await tryAsync(() => eda.pcb_PrimitiveLine.create(net, layer as any, sx, sy, ex, ey, width));
		if ('error' in r || !r.value)
			return fail(`PCB 布线第 ${i + 1} 段失败${'error' in r ? `：${r.error}` : '（API 返回空）'}。`, '已布段见 segments，可用 pcb_delete 回滚。', { segments });
		segments.push(primSummary(r.value));
	}
	return { ok: true, net, layer, lineWidth: width, segments };
}

async function pcbVia(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, 'PCB 放过孔');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_PCB, 'PCB');
	if (wrong)
		return wrong;
	const r = await tryAsync(() => eda.pcb_PrimitiveVia.create(
		strArg(args, 'net') ?? '', numArg(args, 'x', 0)!, numArg(args, 'y', 0)!,
		numArg(args, 'holeDiameter', 12)!, numArg(args, 'diameter', 24)!,
	));
	if ('error' in r)
		return fail(`PCB 放过孔失败：${r.error}`);
	if (!r.value)
		return fail('PCB 放过孔未成功（API 返回空）。');
	return { ok: true, via: primSummary(r.value) };
}

async function pcbPour(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, 'PCB 铺铜');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_PCB, 'PCB');
	if (wrong)
		return wrong;
	const pts = pointsArg(args);
	if (!pts || pts.length < 3)
		return fail('pcb_pour 需要 points 多边形至少 3 点 [[x,y],...]（mil）。');
	const polygon = pick(() => eda.pcb_MathPolygon.createPolygon(pts.flat() as any));
	if (!polygon)
		return fail('铺铜多边形构造失败，请检查 points 坐标。');
	const net = strArg(args, 'net') ?? '';
	const layer = layerArg(args, 1);
	const r = await tryAsync(() => (eda.pcb_PrimitivePour.create as any)(
		net, layer, polygon, undefined, undefined, strArg(args, 'pourName'), undefined, numArg(args, 'lineWidth'),
	));
	if ('error' in r)
		return fail(`PCB 铺铜失败：${r.error}`);
	if (!r.value)
		return fail('PCB 铺铜未成功（API 返回空）。');
	const rebuild = await tryAsync(() => eda.pcb_PrimitivePour.rebuildCopperRegions([(r.value as any).getState_PrimitiveId()]));
	return compact({
		ok: true,
		pour: primSummary(r.value),
		net,
		layer,
		rebuilt: 'value' in rebuild ? (Array.isArray(rebuild.value) ? rebuild.value.length : true) : undefined,
		rebuildNote: 'error' in rebuild ? `重建铺铜失败：${rebuild.error}，可在 EDA 里手动重建` : undefined,
	});
}

async function pcbPad(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, 'PCB 放焊盘');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_PCB, 'PCB');
	if (wrong)
		return wrong;
	const r = await tryAsync(() => (eda.pcb_PrimitivePad.create as any)(
		layerArg(args, 12), strArg(args, 'padNumber') ?? '1', numArg(args, 'x', 0)!, numArg(args, 'y', 0)!,
		numArg(args, 'rotation', 0)!, undefined, strArg(args, 'net'),
	));
	if ('error' in r)
		return fail(`PCB 放焊盘失败：${r.error}`);
	if (!r.value)
		return fail('PCB 放焊盘未成功（API 返回空）。');
	return { ok: true, pad: primSummary(r.value) };
}

async function pcbText(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, 'PCB 放丝印文本');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_PCB, 'PCB');
	if (wrong)
		return wrong;
	const text = strArg(args, 'text') ?? strArg(args, 'content');
	if (!text)
		return fail('pcb_text 缺少 text。');
	const r = await tryAsync(() => (eda.pcb_PrimitiveString.create as any)(
		layerArg(args, 3), numArg(args, 'x', 0)!, numArg(args, 'y', 0)!, text,
		strArg(args, 'fontFamily') ?? 'default', numArg(args, 'fontSize', 60)!, numArg(args, 'lineWidth', 10)!,
		undefined, numArg(args, 'rotation', 0)!, false, 0, false, false,
	));
	if ('error' in r)
		return fail(`PCB 放丝印文本失败：${r.error}`);
	if (!r.value)
		return fail('PCB 放丝印文本未成功（API 返回空）。');
	return { ok: true, string: primSummary(r.value), text };
}

async function documentSave(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '保存文档');
	if (denied)
		return denied;
	const scope = strArg(args, 'scope') ?? 'both';
	const result: Record<string, any> = { ok: true, scope };
	if (scope === 'sch' || scope === 'both' || scope === 'schematic') {
		const r = await tryAsync(() => eda.sch_Document.save());
		result.sch = 'value' in r ? r.value : { error: r.error, note: '原理图未打开时保存会失败' };
	}
	if (scope === 'pcb' || scope === 'both') {
		const r = await tryAsync(() => eda.pcb_Document.save());
		result.pcb = 'value' in r ? r.value : { error: r.error, note: 'PCB 未打开时保存会失败' };
	}
	return result;
}

async function importChanges(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '原理图/PCB 同步');
	if (denied)
		return denied;
	const target = strArg(args, 'target') ?? 'pcb';
	if (target === 'sch' || target === 'schematic') {
		const r = await tryAsync(() => eda.sch_Document.importChanges());
		return 'error' in r ? fail(`同步到原理图失败：${r.error}`) : { ok: r.value !== false, target: 'sch', result: r.value };
	}
	const r = await tryAsync(() => eda.pcb_Document.importChanges(strArg(args, 'uuid')));
	return 'error' in r ? fail(`同步到 PCB（更新 PCB）失败：${r.error}`, '确认已打开 PCB 且原理图已保存。') : { ok: r.value !== false, target: 'pcb', result: r.value };
}

async function projectModify(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '修改工程');
	if (denied)
		return denied;
	let uuid = strArg(args, 'projectUuid');
	if (!uuid) {
		const info = await projectInfo().catch(() => null);
		uuid = info?.project?.uuid;
	}
	if (!uuid)
		return fail('project_modify 拿不到工程 uuid，请传 projectUuid 或先打开工程。');
	const result: Record<string, any> = { ok: true, projectUuid: uuid };
	const name = strArg(args, 'name') ?? strArg(args, 'friendlyName');
	if (name)
		result.renamed = pick(() => eda.dmt_Project.modifyProjectFriendlyName(uuid!, name));
	if (args?.description !== undefined)
		result.descriptionUpdated = pick(() => eda.dmt_Project.modifyProjectDescription(uuid!, String(args.description)));
	if (!name && args?.description === undefined)
		return fail('project_modify 需要 name 或 description 至少一项。');
	return result;
}

async function documentRename(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '文档改名');
	if (denied)
		return denied;
	const kind = strArg(args, 'kind');
	const uuid = strArg(args, 'uuid');
	const name = strArg(args, 'name');
	if (!kind || !uuid || !name)
		return fail('document_rename 需要 kind（schematic|schematic_page|pcb|board）、uuid（board 时为原板名）、name。');
	const run = kind === 'schematic'
		? () => eda.dmt_Schematic.modifySchematicName(uuid, name)
		: kind === 'schematic_page'
			? () => eda.dmt_Schematic.modifySchematicPageName(uuid, name)
			: kind === 'pcb'
				? () => eda.dmt_Pcb.modifyPcbName(uuid, name)
				: kind === 'board'
					? () => eda.dmt_Board.modifyBoardName(uuid, name)
					: null;
	if (!run)
		return fail(`document_rename kind 不合法：${kind}。`);
	const r = await tryAsync(run);
	return 'error' in r ? fail(`文档改名失败：${r.error}`) : { ok: r.value !== false, kind, uuid, name, result: r.value };
}

async function autoRoute(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '自动布线/布局');
	if (denied)
		return denied;
	const target = strArg(args, 'target') ?? 'pcb';
	const mode = strArg(args, 'mode') ?? 'route';
	const props = (args?.props && typeof args.props === 'object') ? args.props : undefined;
	let run: () => Promise<any>;
	if (target === 'sch' || target === 'schematic')
		run = () => mode === 'layout' ? eda.sch_Document.autoLayout(props) : eda.sch_Document.autoRouting(props);
	else
		run = () => mode === 'layout' ? eda.pcb_Document.autoLayout() : eda.pcb_Document.autoRouting(props);
	const r = await tryAsync(run);
	if ('error' in r)
		return fail(`自动${mode === 'layout' ? '布局' : '布线'}失败：${r.error}`, '确认对应文档已打开；自动布线参数见 doc_api。', { target, mode });
	return { ok: true, target, mode, result: sanitize(r.value) };
}

async function pcbRebuildPour(args: ToolArgs, ctx: ToolContext = DEFAULT_CTX): Promise<any> {
	const denied = requireWrite(ctx, '重建铺铜');
	if (denied)
		return denied;
	const wrong = await requireDocType(DOC_TYPE_PCB, 'PCB');
	if (wrong)
		return wrong;
	const ids = Array.isArray(args?.primitiveIds) ? args.primitiveIds.filter((x: any) => typeof x === 'string') : undefined;
	const r = await tryAsync(() => ids?.length
		? eda.pcb_PrimitivePour.rebuildCopperRegions(ids)
		: eda.pcb_PrimitivePour.rebuildAllCopperRegions());
	if ('error' in r)
		return fail(`重建铺铜失败：${r.error}`);
	return { ok: true, rebuiltCount: Array.isArray(r.value) ? r.value.length : undefined };
}

export const TOOLS: Record<string, ToolFn> = {
	ping: async () => ({ pong: true, time: Date.now() }),
	account_info: async () => accountInfo(),
	project_info: projectInfo,
	schematic_components: schematicComponents,
	pcb_info: pcbInfo,
	drc_run: drcRun,
	doctor,
	invoke,
	session_list: sessionList,
	session_open: sessionOpen,
	project_create: projectCreate,
	document_create: documentCreate,
	document_open: documentOpen,
	export_file: exportFile,
	order_open: orderOpen,
	library_search: librarySearch,
	sch_place_component: schPlaceComponent,
	sch_wire: schWire,
	sch_text: schText,
	sch_modify: (args, ctx) => primitiveModify(args, ctx, 'sch'),
	sch_delete: (args, ctx) => primitiveDelete(args, ctx, 'sch'),
	pcb_place_component: pcbPlaceComponent,
	pcb_track: pcbTrack,
	pcb_via: pcbVia,
	pcb_pour: pcbPour,
	pcb_pad: pcbPad,
	pcb_text: pcbText,
	pcb_modify: (args, ctx) => primitiveModify(args, ctx, 'pcb'),
	pcb_delete: (args, ctx) => primitiveDelete(args, ctx, 'pcb'),
	pcb_rebuild_pour: pcbRebuildPour,
	document_save: documentSave,
	import_changes: importChanges,
	project_modify: projectModify,
	document_rename: documentRename,
	auto_route: autoRoute,
};
