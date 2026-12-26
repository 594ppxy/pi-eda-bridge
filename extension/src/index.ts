/**
 * Pi 云端桥接 —— 扩展入口
 *
 * 云端 AI 经 MCP → 中继 → WebSocket 操控本地嘉立创 EDA，默认只读。
 *
 * 面板通信：iframe 内只用 eda.sys_MessageBus 与主线程通信（不直接调其它
 * eda.* API），配置与连接动作全部由主线程执行。若 iframe 里拿不到 eda
 * 对象，iframe 会退到 window.parent.postMessage，主线程同样监听；
 * 再不行还有菜单里的「输入配对码」对话框兜底。
 */
import * as bridge from './bridge';

const TOPIC_CMD = 'pi-bridge:cmd'; // iframe → 主线程
const TOPIC_STATE = 'pi-bridge:state'; // 主线程 → iframe
const PANEL_ID = 'pi-eda-bridge-panel';

let initialized = false;

function publishState(): void {
	try {
		eda.sys_MessageBus.publish(TOPIC_STATE, bridge.getState());
	}
	catch { /* 面板没开时发布失败无所谓 */ }
}

async function handlePanelCommand(msg: any): Promise<void> {
	if (!msg || typeof msg.cmd !== 'string')
		return;
	switch (msg.cmd) {
		case 'getState':
			publishState();
			break;
		case 'connect': {
			if (typeof msg.serverUrl === 'string' && msg.serverUrl.trim())
				await bridge.setServerUrl(msg.serverUrl);
			if (typeof msg.allowWrite === 'boolean')
				await bridge.setAllowWrite(msg.allowWrite);
			const code = typeof msg.code === 'string' ? msg.code.trim() : '';
			if (code) {
				bridge.connectWithCode(code);
			}
			else if (!bridge.connectWithToken()) {
				eda.sys_Dialog.showInformationMessage('尚未绑定，请输入配对码后再连接。', 'Pi 云端桥接');
			}
			break;
		}
		case 'disconnect':
			bridge.disconnect();
			break;
		case 'unbind':
			await bridge.unbind();
			break;
		case 'setAllowWrite':
			if (typeof msg.value === 'boolean')
				await bridge.setAllowWrite(msg.value);
			break;
		case 'setServerUrl':
			if (typeof msg.serverUrl === 'string')
				await bridge.setServerUrl(msg.serverUrl);
			break;
		default:
			break;
	}
	publishState();
}

function ensureInit(): void {
	if (initialized)
		return;
	initialized = true;
	bridge.loadConfig();
	bridge.onStateChange(() => publishState());
	try {
		eda.sys_MessageBus.subscribe(TOPIC_CMD, (message: any) => {
			void handlePanelCommand(message);
		});
	}
	catch { /* 消息总线不可用时靠对话框兜底 */ }
	// iframe 拿不到 eda 对象时的 postMessage 兜底通道
	try {
		if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
			window.addEventListener('message', (event: MessageEvent) => {
				const data = (event as MessageEvent<any>)?.data;
				if (data && data.__piBridge === true)
					void handlePanelCommand(data);
			});
		}
	}
	catch { /* 主线程无 window 时忽略 */ }
}

export function activate(status?: 'onStartupFinished', arg?: string): void {
	void status;
	void arg;
	ensureInit();
	// 已绑定过就自动连接
	bridge.connectWithToken();
}

export function openPanel(): void {
	ensureInit();
	void eda.sys_IFrame.openIFrame('/iframe/index.html', 420, 520, PANEL_ID, {
		title: 'Pi 云端桥接',
		grayscaleMask: false,
	}).then(() => publishState()).catch(() => {
		eda.sys_Dialog.showInformationMessage('面板打开失败，可改用菜单「输入配对码」连接。', 'Pi 云端桥接');
	});
}

const STATUS_TEXT: Record<bridge.BridgeStatus, string> = {
	disconnected: '未连接',
	connecting: '连接中…',
	pairing: '配对中…',
	connected: '已连接',
	error: '出错',
};

export function showStatus(): void {
	ensureInit();
	const s = bridge.getState();
	const lines = [
		`状态：${STATUS_TEXT[s.status]}`,
		`服务器：${s.serverUrl}`,
		`绑定：${s.paired ? `已绑定${s.deviceId ? `（设备 ${s.deviceId}）` : ''}` : '未绑定'}`,
		`写操作 / 执行 JS：${s.allowWrite ? '已允许（云端 AI 可执行任意 JS 修改工程、创建工程/文档、打开下单页，不会自动付款）' : '只读（invoke 仅只读白名单，导出/导航可用）'}`,
	];
	if (s.lastError)
		lines.push(`最近错误：${s.lastError}`);
	eda.sys_Dialog.showInformationMessage(lines.join('\n'), 'Pi 云端桥接 · 连接状态');
}

/** 对话框兜底配对：面板打不开时也能连 */
export function pairByDialog(): void {
	ensureInit();
	eda.sys_Dialog.showInputDialog(
		'输入云端给出的配对码（形如 XXXX-XXXX）',
		`服务器：${bridge.getState().serverUrl}\n请先确认已开启扩展的「允许外部交互」权限。`,
		'Pi 云端桥接 · 配对',
		'text',
		'',
		undefined,
		(value: any) => {
			const code = typeof value === 'string' ? value.trim() : '';
			if (code)
				bridge.connectWithCode(code);
		},
	);
}

export function disconnectBridge(): void {
	ensureInit();
	bridge.disconnect();
	eda.sys_Dialog.showInformationMessage('已断开连接（绑定保留，可在面板重新连接）。', 'Pi 云端桥接');
}
