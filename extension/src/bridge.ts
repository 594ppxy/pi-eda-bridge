/**
 * Pi 云端桥接 —— WebSocket 连接状态机
 *
 * 协议（与中继约定）：
 * - 连上后先发 hello：配对时带 code，已绑定时带 device_token，
 *   并附 client 与 account（account 带 username/nickname/avatar/uuid（uuid 仅供中继算绑定哈希））
 * - 中继回 paired（存 device_token）/ ready / error
 * - 中继发 rpc，插件回 rpc_result；双向 ping/pong 心跳
 *
 * 官方 sys_WebSocket 没有 onClose/onError 回调，断线只能靠心跳看门狗发现：
 * 每 25s 发 ping，超过 75s 没收到任何消息就判定断线，close 后退避重连。
 * 重连/换地址前必须先 close 再 register——同 ID 参数变更不生效是官方明说的坑。
 */
import { accountIdentity, PLUGIN_VERSION, TOOLS } from './tools';

export const DEFAULT_SERVER_URL = 'wss://ppx945.cc.cd/eda-ws';
export const CLIENT_INFO = { name: 'pi-eda-bridge', version: PLUGIN_VERSION };

const WS_ID = 'pi-eda-bridge';
const KEY_SERVER_URL = 'piBridge.serverUrl';
const KEY_DEVICE_TOKEN = 'piBridge.deviceToken';
const KEY_DEVICE_ID = 'piBridge.deviceId';
const KEY_ALLOW_WRITE = 'piBridge.allowWrite';

const HEARTBEAT_MS = 25_000;
const WATCHDOG_MS = 75_000;
const HELLO_TIMEOUT_MS = 15_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const PAIRING_MAX_ATTEMPTS = 3;

export type BridgeStatus = 'disconnected' | 'connecting' | 'pairing' | 'connected' | 'error';

export interface BridgeState {
	status: BridgeStatus;
	serverUrl: string;
	paired: boolean;
	deviceId?: string;
	allowWrite: boolean;
	lastError?: string;
}

type StateListener = (state: BridgeState) => void;

let status: BridgeStatus = 'disconnected';
let lastError: string | undefined;
let serverUrl: string = DEFAULT_SERVER_URL;
let deviceToken: string | undefined;
let deviceId: string | undefined;
let allowWrite = false;

let pendingCode: string | undefined;
let pairingAttempts = 0;
let manualStop = true;
let backoffMs = BACKOFF_MIN_MS;
let generation = 0; // 每次 register 自增，旧连接的回调凭此失效
let lastSeenAt = 0;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let helloTimer: ReturnType<typeof setTimeout> | undefined;

const listeners = new Set<StateListener>();

export function onStateChange(fn: StateListener): void {
	listeners.add(fn);
}

export function getState(): BridgeState {
	return {
		status,
		serverUrl,
		paired: !!deviceToken,
		deviceId,
		allowWrite,
		lastError,
	};
}

function emit(): void {
	const state = getState();
	for (const fn of listeners) {
		try {
			fn(state);
		}
		catch { /* 监听者出错不影响连接 */ }
	}
}

function setStatus(next: BridgeStatus, error?: string): void {
	status = next;
	if (error !== undefined)
		lastError = error;
	emit();
}

function errMsg(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

/** 从 sys_Storage 读配置（getExtensionUserConfig 是同步返回） */
export function loadConfig(): void {
	try {
		const url = eda.sys_Storage.getExtensionUserConfig(KEY_SERVER_URL);
		if (typeof url === 'string' && url.trim())
			serverUrl = url.trim();
		const token = eda.sys_Storage.getExtensionUserConfig(KEY_DEVICE_TOKEN);
		if (typeof token === 'string' && token)
			deviceToken = token;
		const id = eda.sys_Storage.getExtensionUserConfig(KEY_DEVICE_ID);
		if (typeof id === 'string' && id)
			deviceId = id;
		allowWrite = eda.sys_Storage.getExtensionUserConfig(KEY_ALLOW_WRITE) === true;
	}
	catch { /* 存储不可用时用默认值 */ }
}

async function saveConfig(key: string, value: any): Promise<void> {
	try {
		await eda.sys_Storage.setExtensionUserConfig(key, value);
	}
	catch { /* 存不进去不阻塞连接，下次启动会重新配对 */ }
}

export async function setAllowWrite(value: boolean): Promise<void> {
	allowWrite = value;
	await saveConfig(KEY_ALLOW_WRITE, value);
	emit();
}

export async function setServerUrl(url: string): Promise<void> {
	const trimmed = url.trim();
	if (!trimmed || trimmed === serverUrl)
		return;
	serverUrl = trimmed;
	await saveConfig(KEY_SERVER_URL, trimmed);
	emit();
	// 换地址必须 close 后重新 register；已绑定则直接连新地址
	if (!manualStop || deviceToken) {
		manualStop = false;
		startConnection();
	}
}

function clearTimers(): void {
	if (heartbeatTimer !== undefined)
		clearInterval(heartbeatTimer);
	if (reconnectTimer !== undefined)
		clearTimeout(reconnectTimer);
	if (helloTimer !== undefined)
		clearTimeout(helloTimer);
	heartbeatTimer = reconnectTimer = helloTimer = undefined;
}

function closeSocket(): void {
	try {
		eda.sys_WebSocket.close(WS_ID);
	}
	catch { /* 未开外部交互时 close 也会 throw，忽略 */ }
}

function send(obj: Record<string, any>): boolean {
	try {
		eda.sys_WebSocket.send(WS_ID, JSON.stringify(obj));
		return true;
	}
	catch {
		return false;
	}
}

function scheduleReconnect(): void {
	if (manualStop)
		return;
	if (pendingCode && pairingAttempts >= PAIRING_MAX_ATTEMPTS) {
		// 配对码可能已失效，别拿着它无限重试，等用户重新输入
		pendingCode = undefined;
		setStatus('error', lastError ?? '配对失败，请重新输入配对码');
		return;
	}
	setStatus('connecting');
	const delay = backoffMs;
	backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
	reconnectTimer = setTimeout(() => {
		if (!manualStop)
			startConnection();
	}, delay);
}

/** 连接断了/失败了：关掉旧连接，退避重连 */
function handleDrop(reason: string): void {
	clearTimers();
	generation++;
	closeSocket();
	if (manualStop) {
		setStatus('disconnected');
		return;
	}
	lastError = reason;
	scheduleReconnect();
}

function startHeartbeat(gen: number): void {
	if (heartbeatTimer !== undefined)
		clearInterval(heartbeatTimer);
	heartbeatTimer = setInterval(() => {
		if (gen !== generation || manualStop)
			return;
		if (Date.now() - lastSeenAt > WATCHDOG_MS) {
			handleDrop('心跳超时，连接已断开');
			return;
		}
		if (!send({ type: 'ping' }))
			handleDrop('发送心跳失败，连接已断开');
	}, HEARTBEAT_MS);
}

async function handleRpc(msg: any): Promise<void> {
	const id = msg.id;
	const tool = typeof msg.tool === 'string' ? TOOLS[msg.tool] : undefined;
	if (!tool) {
		send({ type: 'rpc_result', id, ok: false, error: `unknown tool: ${String(msg.tool)}` });
		return;
	}
	try {
		const result = await tool((msg.args ?? {}) as Record<string, any>, { allowWrite, bridgeState: () => getState() });
		send({ type: 'rpc_result', id, ok: true, result });
	}
	catch (e) {
		send({ type: 'rpc_result', id, ok: false, error: errMsg(e) });
	}
}

function onMessage(gen: number, event: MessageEvent<any>): void {
	if (gen !== generation)
		return;
	lastSeenAt = Date.now();
	let msg: any;
	try {
		msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
	}
	catch {
		return; // 非 JSON 消息忽略
	}
	switch (msg?.type) {
		case 'ping':
			send({ type: 'pong' });
			break;
		case 'pong':
			break;
		case 'paired': {
			if (typeof msg.device_token === 'string' && msg.device_token) {
				deviceToken = msg.device_token;
				void saveConfig(KEY_DEVICE_TOKEN, deviceToken);
			}
			if (typeof msg.device_id === 'string') {
				deviceId = msg.device_id;
				void saveConfig(KEY_DEVICE_ID, deviceId);
			}
			pendingCode = undefined;
			pairingAttempts = 0;
			backoffMs = BACKOFF_MIN_MS;
			if (helloTimer !== undefined)
				clearTimeout(helloTimer);
			lastError = undefined;
			setStatus('connected');
			startHeartbeat(gen);
			break;
		}
		case 'ready': {
			if (typeof msg.device_id === 'string') {
				deviceId = msg.device_id;
				void saveConfig(KEY_DEVICE_ID, deviceId);
			}
			pendingCode = undefined;
			pairingAttempts = 0;
			backoffMs = BACKOFF_MIN_MS;
			if (helloTimer !== undefined)
				clearTimeout(helloTimer);
			lastError = undefined;
			setStatus('connected');
			startHeartbeat(gen);
			break;
		}
		case 'error': {
			const reason = typeof msg.error === 'string' ? msg.error : '中继返回错误';
			// hello 被拒（配对码错/token 失效）时重试无意义，停下来等用户处理
			manualStop = true;
			pendingCode = undefined;
			clearTimers();
			generation++;
			closeSocket();
			setStatus('error', reason);
			break;
		}
		case 'rpc':
			void handleRpc(msg);
			break;
		default:
			break;
	}
}

function onConnected(gen: number): void {
	if (gen !== generation)
		return;
	lastSeenAt = Date.now();
	const account = accountIdentity();
	const hello: Record<string, any> = pendingCode
		? { type: 'hello', code: pendingCode, client: CLIENT_INFO, account }
		: { type: 'hello', device_token: deviceToken, client: CLIENT_INFO, account };
	if (!send(hello)) {
		handleDrop('发送 hello 失败');
		return;
	}
	setStatus(pendingCode ? 'pairing' : 'connecting');
	helloTimer = setTimeout(() => {
		if (gen === generation && status !== 'connected')
			handleDrop('等待中继响应超时');
	}, HELLO_TIMEOUT_MS);
	// hello 阶段也启动心跳看门狗，防连接假死
	startHeartbeat(gen);
}

function startConnection(): void {
	clearTimers();
	generation++;
	const gen = generation;
	// 同 ID 参数变更不生效：重连/换地址前先 close
	closeSocket();
	if (pendingCode)
		pairingAttempts++;
	setStatus(pendingCode ? 'pairing' : 'connecting');
	try {
		eda.sys_WebSocket.register(
			WS_ID,
			serverUrl,
			event => onMessage(gen, event),
			() => onConnected(gen),
		);
	}
	catch (e) {
		// 多半是没开「允许外部交互」
		handleDrop(`无法建立连接（请确认已开启扩展的「允许外部交互」权限）：${errMsg(e)}`);
		return;
	}
	// register 后若迟迟连不上（地址错/中继没起），onConnected 不触发，靠超时兜底
	helloTimer = setTimeout(() => {
		if (gen === generation && status !== 'connected')
			handleDrop('连接超时，请检查服务器地址');
	}, HELLO_TIMEOUT_MS);
}

/** 用配对码连接（重新配对会覆盖已有绑定） */
export function connectWithCode(code: string): void {
	pendingCode = code.trim().toUpperCase();
	pairingAttempts = 0;
	backoffMs = BACKOFF_MIN_MS;
	manualStop = false;
	lastError = undefined;
	startConnection();
}

/** 用已存 device_token 连接 */
export function connectWithToken(): boolean {
	if (!deviceToken)
		return false;
	pendingCode = undefined;
	backoffMs = BACKOFF_MIN_MS;
	manualStop = false;
	startConnection();
	return true;
}

/** 断开连接（保留绑定，下次可直接重连） */
export function disconnect(): void {
	manualStop = true;
	pendingCode = undefined;
	clearTimers();
	generation++;
	closeSocket();
	setStatus('disconnected');
}

/** 解绑：断开并清除已存 device_token/device_id */
export async function unbind(): Promise<void> {
	disconnect();
	deviceToken = undefined;
	deviceId = undefined;
	try {
		await eda.sys_Storage.deleteExtensionUserConfig(KEY_DEVICE_TOKEN);
		await eda.sys_Storage.deleteExtensionUserConfig(KEY_DEVICE_ID);
	}
	catch { /* 删不掉就写空值兜底 */
		await saveConfig(KEY_DEVICE_TOKEN, '');
		await saveConfig(KEY_DEVICE_ID, '');
	}
	emit();
}
