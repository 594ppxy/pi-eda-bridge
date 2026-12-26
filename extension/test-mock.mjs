/**
 * 离线 mock 测试：mock global eda，跑新工具（不连真机、不正式 build）。
 * 用法：node test-mock.mjs
 * 原理：esbuild 把 src/tools.ts 打到临时文件再 import；tools 运行时才读 global eda。
 */
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';

const out = join(mkdtempSync(join(tmpdir(), 'pi-eda-tools-')), 'tools.mjs');
buildSync({ entryPoints: [new URL('./src/tools.ts', import.meta.url).pathname], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
const { TOOLS, PLUGIN_VERSION } = await import(out);

const calls = [];
const rec = (name, impl) => async (...a) => { calls.push([name, ...a]); return impl?.(...a); };

let currentDocType = 3; // PCB
globalThis.eda = {
	sys_Environment: {
		isWeb: () => true,
		isClient: () => false,
		isJLCEDAProEdition: () => true,
		isEasyEDAProEdition: () => false,
		isProPrivateEdition: () => false,
		isOnlineMode: () => true,
		isHalfOfflineMode: () => false,
		isOfflineMode: () => false,
		getEditorCurrentVersion: () => '3.2.0',
		getUserInfo: () => ({ username: 'pipi', nickname: '皮皮', avatar: 'x', uuid: 'SECRET-UUID', customerCode: 'SECRET' }),
	},
	dmt_Project: {
		getCurrentProjectInfo: rec('getCurrentProjectInfo', () => ({ name: 'demo', friendlyName: 'Demo', uuid: 'proj-1', data: [] })),
		getAllProjectsUuid: rec('getAllProjectsUuid', () => ['proj-1', 'proj-2']),
		openProject: rec('openProject', () => true),
		waitForReady: rec('waitForReady', () => true),
		createProject: rec('createProject', () => 'proj-new'),
	},
	dmt_SelectControl: {
		getCurrentDocumentInfo: rec('getCurrentDocumentInfo', () => ({ documentType: currentDocType, uuid: 'doc-pcb', parentProjectUuid: 'proj-1' })),
	},
	dmt_EditorControl: {
		openDocument: rec('openDocument', uuid => `tab-${uuid}`),
		getSplitScreenTree: rec('getSplitScreenTree', () => ({
			id: 'split-1',
			tabs: [{ title: 'PCB1', tabId: 'tab-doc-pcb', documentType: 3 }],
			children: [{ id: 'split-2', tabs: [{ title: 'SCH1', tabId: 'tab-doc-sch', documentType: 1 }] }],
		})),
		getTabsBySplitScreenId: rec('getTabsBySplitScreenId', id => [{ title: `T-${id}`, tabId: `tab-${id}`, documentType: 3 }]),
	},
	dmt_Board: {
		getAllBoardsInfo: rec('getAllBoardsInfo', () => [{ name: 'Board1', parentProjectUuid: 'proj-1', schematic: { uuid: 'sch-1', name: 'SCH1', page: [{ uuid: 'page-1', name: 'P1', parentSchematicUuid: 'sch-1' }] }, pcb: { uuid: 'doc-pcb', name: 'PCB1' } }]),
		createBoard: rec('createBoard', () => 'Board2'),
	},
	dmt_Schematic: {
		getAllSchematicsInfo: rec('getAllSchematicsInfo', () => [{ uuid: 'sch-1', name: 'SCH1', page: [{ uuid: 'page-1', name: 'P1', parentSchematicUuid: 'sch-1' }] }]),
		getAllSchematicPagesInfo: rec('getAllSchematicPagesInfo', () => [{ uuid: 'page-1', name: 'P1', parentSchematicUuid: 'sch-1' }]),
		getCurrentSchematicInfo: rec('getCurrentSchematicInfo', () => ({ uuid: 'sch-1', name: 'SCH1', page: [] })),
		createSchematic: rec('createSchematic', () => 'sch-new'),
		createSchematicPage: rec('createSchematicPage', () => 'page-new'),
	},
	dmt_Pcb: {
		getAllPcbsInfo: rec('getAllPcbsInfo', () => [{ uuid: 'doc-pcb', name: 'PCB1' }]),
		createPcb: rec('createPcb', () => 'pcb-new'),
	},
	pcb_ManufactureData: {
		getGerberFile: rec('getGerberFile', () => new File(['GERBER-DATA'], 'gerber.zip', { type: 'application/zip' })),
		getBomFile: rec('getBomFile', () => new File(['a,b'], 'bom.csv', { type: 'text/csv' })),
		getManufactureData: rec('getManufactureData', () => new File([new Uint8Array(3 * 1024 * 1024 + 1)], 'big.zip')),
		getPcbOrderUrl: rec('getPcbOrderUrl', () => 'https://example.invalid/order/pcb'),
		getComponentsOrderUrl: rec('getComponentsOrderUrl', () => 'https://example.invalid/order/components'),
		placePcbOrder: rec('placePcbOrder', () => { throw new Error('绝不该被调用'); }),
	},
	sch_ManufactureData: {
		getBomFile: rec('getBomFileSch', () => new File(['x'], 'bom-sch.csv')),
		getSmtComponentsOrderUrl: rec('getSmtOrderUrlSch', () => 'https://example.invalid/order/smt-sch'),
	},
	sys_Storage: {
		getExtensionUserConfig: rec('getExtensionUserConfig', () => 'DEVICE-TOKEN-SECRET'),
	},
};

const ro = { allowWrite: false, bridgeState: () => ({ status: 'connected', paired: true, serverUrl: 'wss://example.invalid/eda-ws', allowWrite: false }) };
const rw = { allowWrite: true, bridgeState: () => ({ status: 'connected', paired: true, allowWrite: true }) };
let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };

// doctor
{
	const r = await TOOLS.doctor({}, ro);
	check('doctor', () => {
		assert.equal(r.ok, true);
		assert.equal(r.plugin.version, '0.3.0');
		assert.equal(PLUGIN_VERSION, '0.3.0');
		assert.equal(r.eda.version, '3.2.0');
		assert.equal(r.eda.platform, 'web');
		assert.equal(r.eda.mode, 'online');
		assert.equal(r.account.nickname, '皮皮');
		assert.equal(r.allowWrite, false);
		assert.equal(r.currentProject.uuid, 'proj-1');
		assert.equal(r.currentDocument.documentTypeName, 'PCB');
		assert.ok(r.permissionHint.includes('外部交互'));
		assert.ok(!JSON.stringify(r).includes('SECRET'));
	});
}

// invoke 只读放行
{
	const r = await TOOLS.invoke({ code: 'eda.sys_Environment.getEditorCurrentVersion()' }, ro);
	check('invoke readonly allow sys_Environment', () => { assert.equal(r.ok, true); assert.equal(r.result, '3.2.0'); });
	const r2 = await TOOLS.invoke({ code: 'await eda.dmt_Project.getCurrentProjectInfo()' }, ro);
	check('invoke readonly allow get* + sanitize', () => { assert.equal(r2.ok, true); assert.equal(r2.result.uuid, 'proj-1'); });
	const r3 = await TOOLS.invoke({ code: '(await eda.dmt_Project.getAllProjectsUuid()).length' }, ro);
	check('invoke readonly allow (await ...).length', () => { assert.equal(r3.ok, true); assert.equal(r3.result, 2); });
}

// invoke 只读拒绝
for (const [name, code] of [
	['create verb', "eda.dmt_Project.createProject('x')"],
	['multi statement', 'eda.dmt_Project.getAllProjectsUuid(); eda.dmt_Project.createProject("x")'],
	['assignment', 'eda.x = 1'],
	['arrow callback', 'eda.dmt_Project.getAllProjectsUuid().then(() => 1)'],
	['storage token leak', "eda.sys_Storage.getExtensionUserConfig('piBridge.deviceToken')"],
	['getUserInfo leak', 'eda.sys_Environment.getUserInfo()'],
	['order url bypass', 'eda.pcb_ManufactureData.getPcbOrderUrl()'],
	['nested write call', "eda.dmt_Project.getProjectInfo(eda.dmt_Project.createProject('x'))"],
	['non-whitelist method', 'eda.dmt_EditorControl.openDocument("doc-pcb")'],
	['template string', 'eda.dmt_Project.getProjectInfo(`proj-1`)'],
]) {
	const r = await TOOLS.invoke({ code }, ro);
	check(`invoke readonly reject: ${name}`, () => {
		assert.equal(r.ok, false, JSON.stringify(r));
		assert.equal(r.rejected, true);
		assert.ok(r.hint.includes('允许写操作 / 执行 JS'), r.hint);
		assert.ok(!JSON.stringify(r).includes('SECRET'));
	});
}

// invoke 写开关：表达式自动 return + 语句体显式 return + sanitize
{
	const r = await TOOLS.invoke({ code: "eda.dmt_Project.createProject('NewProj')" }, rw);
	check('invoke write expression', () => { assert.equal(r.ok, true); assert.equal(r.result, 'proj-new'); });
	const r2 = await TOOLS.invoke({ code: 'const a = { x: 1 }; a.self = a; return { a, f: new File(["hi"], "a.txt"), u: undefined, b: 10n, fn: () => 1 };' }, rw);
	check('invoke write statements + sanitize guards', () => {
		assert.equal(r2.ok, true, JSON.stringify(r2));
		assert.equal(r2.result.a.self.__circular, true);
		assert.equal(r2.result.f.__file, true);
		assert.equal(r2.result.f.name, 'a.txt');
		assert.equal(r2.result.u.__type, 'undefined');
		assert.equal(r2.result.b.__type, 'bigint');
		assert.equal(r2.result.fn.__type, 'function');
	});
	const r3 = await TOOLS.invoke({ code: 'await new Promise(r => setTimeout(r, 200)); return 1;', timeoutMs: 50 }, rw);
	check('invoke timeout', () => { assert.equal(r3.ok, false); assert.equal(r3.timedOut, true); assert.ok(r3.hint.includes('无法取消')); });
	const r4 = await TOOLS.invoke({ code: 'x'.repeat(100 * 1024 + 1) }, rw);
	check('invoke code too long', () => assert.equal(r4.ok, false));
}

// session_list / session_open / document_open（只读可用）
{
	const r = await TOOLS.session_list({}, ro);
	check('session_list', () => {
		assert.equal(r.ok, true);
		assert.equal(r.boards[0].schematic.pages[0].uuid, 'page-1');
		assert.equal(r.schematicPages[0].uuid, 'page-1');
		assert.equal(r.pcbs[0].uuid, 'doc-pcb');
		assert.equal(r.editor.tabsBySplitScreenId['split-1'][0].tabId, 'tab-split-1');
		assert.deepEqual(r.allProjects.uuids, ['proj-1', 'proj-2']);
		assert.ok(r.note.includes('单窗口'));
	});
	const r2 = await TOOLS.session_open({ projectUuid: 'proj-2', documentUuid: 'page-1' }, ro);
	check('session_open readonly', () => { assert.equal(r2.ok, true); assert.equal(r2.tabId, 'tab-page-1'); });
	const r3 = await TOOLS.session_open({}, ro);
	check('session_open missing args', () => assert.equal(r3.ok, false));
	const r4 = await TOOLS.document_open({ documentUuid: 'doc-pcb' }, ro);
	check('document_open readonly', () => { assert.equal(r4.ok, true); assert.equal(r4.tabId, 'tab-doc-pcb'); });
}

// project_create / document_create 拒绝与放行
{
	const r = await TOOLS.project_create({ name: 'X' }, ro);
	check('project_create readonly reject', () => { assert.equal(r.ok, false); assert.ok(r.hint.includes('允许写操作')); });
	const r2 = await TOOLS.project_create({ name: 'NewProj', description: 'd' }, rw);
	check('project_create write', () => { assert.equal(r2.ok, true); assert.equal(r2.uuid, 'proj-new'); assert.equal(r2.projectOpened, true); });
	const r3 = await TOOLS.document_create({ kind: 'schematic_page' }, rw);
	check('document_create schematic_page (current schematic fallback)', () => { assert.equal(r3.ok, true); assert.equal(r3.uuid, 'page-new'); assert.equal(r3.tabId, 'tab-page-new'); });
	const r4 = await TOOLS.document_create({ kind: 'pcb', boardName: 'Board1' }, ro);
	check('document_create readonly reject', () => assert.equal(r4.ok, false));
	const r5 = await TOOLS.document_create({ kind: 'nope' }, rw);
	check('document_create bad kind', () => assert.equal(r5.ok, false));
}

// export_file 小文件 / 大文件 / 文档不匹配
{
	currentDocType = 3;
	const r = await TOOLS.export_file({ kind: 'gerber' }, ro);
	check('export gerber small base64', () => {
		assert.equal(r.ok, true);
		assert.equal(r.fileName, 'gerber.zip');
		assert.equal(Buffer.from(r.base64, 'base64').toString(), 'GERBER-DATA');
	});
	const r2 = await TOOLS.export_file({ kind: 'manufacture' }, ro);
	check('export >3MB omits base64', () => {
		assert.equal(r2.ok, true);
		assert.equal(r2.base64Omitted, true);
		assert.equal(r2.base64, undefined);
		assert.ok(r2.hint.includes('saveFile'));
	});
	const r3 = await TOOLS.export_file({ kind: 'bom_sch' }, ro);
	check('export wrong doc friendly', () => { assert.equal(r3.ok, false); assert.equal(r3.isSchematic, false); assert.ok(r3.hint.includes('原理图')); });
	currentDocType = 1;
	const r4 = await TOOLS.export_file({ kind: 'bom_sch', fileType: 'csv' }, ro);
	check('export sch bom on schematic page', () => { assert.equal(r4.ok, true); assert.equal(r4.fileName, 'bom-sch.csv'); });
	currentDocType = 3;
	const r5 = await TOOLS.export_file({ kind: 'bom_pcb', fileType: 'pdf' }, ro);
	check('export bad fileType', () => assert.equal(r5.ok, false));
}

// order_open 拒绝与放行，绝不 place*
{
	const r = await TOOLS.order_open({ kind: 'pcb' }, ro);
	check('order_open readonly reject', () => { assert.equal(r.ok, false); assert.ok(r.hint.includes('允许写操作')); });
	const r2 = await TOOLS.order_open({ kind: 'pcb' }, rw);
	check('order_open write returns url only', () => {
		assert.equal(r2.ok, true);
		assert.equal(r2.url, 'https://example.invalid/order/pcb');
		assert.ok(r2.note.includes('未付款'));
	});
	currentDocType = 1;
	const r3 = await TOOLS.order_open({ kind: 'smt' }, rw);
	check('order_open smt defaults to sch on schematic page', () => { assert.equal(r3.ok, true); assert.equal(r3.source, 'sch'); });
	currentDocType = 3;
	check('place*Order never called', () => assert.ok(!calls.some(([n]) => n.startsWith('place'))));
}


// v0.3.0 写工程工具：mock 补齐命名空间后测门控与成功路径
{
	const prim = id => ({ getState_PrimitiveId: () => id, getState_PrimitiveType: () => 'part', getState_Designator: () => 'R1', getState_X: () => 0, getState_Y: () => 0 });
	Object.assign(globalThis.eda, {
		lib_Device: { search: rec('libDeviceSearch', () => [{ uuid: 'dev-1', libraryUuid: 'lib-1', name: '10k 0603' }]) },
		lib_Footprint: { search: rec('libFootprintSearch', () => [{ uuid: 'fp-1', libraryUuid: 'lib-1', name: 'R0603' }]) },
		lib_Symbol: { search: rec('libSymbolSearch', () => []) },
		sch_PrimitiveComponent: { create: rec('schCreate', () => prim('sch-c1')), createNetFlag: rec('schNetFlag', () => prim('sch-nf1')), modify: rec('schModify', () => prim('sch-c1')), delete: rec('schDelete', () => true) },
		sch_PrimitiveWire: { create: rec('schWire', () => prim('sch-w1')), modify: rec('schWireModify', () => prim('sch-w1')), delete: rec('schWireDelete', () => true) },
		sch_PrimitiveText: { create: rec('schText', () => prim('sch-t1')) },
		sch_Document: { save: rec('schSave', () => true), importChanges: rec('schImport', () => true) },
		pcb_PrimitiveComponent: { create: rec('pcbCreate', () => prim('pcb-c1')), modify: rec('pcbModify', () => prim('pcb-c1')), delete: rec('pcbDelete', () => true) },
		pcb_PrimitiveLine: { create: rec('pcbLine', () => prim('pcb-l1')), delete: rec('pcbLineDelete', () => true), modify: rec('pcbLineModify', () => prim('pcb-l1')) },
		pcb_PrimitiveVia: { create: rec('pcbVia', () => prim('pcb-v1')) },
		pcb_PrimitivePour: { create: rec('pcbPour', () => prim('pcb-p1')), rebuildCopperRegions: rec('pcbRebuild', () => [prim('pcb-pd1')]), rebuildAllCopperRegions: rec('pcbRebuildAll', () => []) },
		pcb_PrimitivePad: { create: rec('pcbPad', () => prim('pcb-pad1')) },
		pcb_PrimitiveString: { create: rec('pcbString', () => prim('pcb-s1')) },
		pcb_MathPolygon: { createPolygon: () => ({}) },
		pcb_Document: { save: rec('pcbSave', () => true), importChanges: rec('pcbImport', () => true), autoRouting: rec('pcbAutoRoute', () => ({ done: true })) },
	});
	globalThis.eda.dmt_Project.modifyProjectFriendlyName = rec('projRename', () => true);
	globalThis.eda.dmt_Pcb = { modifyPcbName: rec('pcbRename', () => true) };

	const s = await TOOLS.library_search({ kind: 'device', key: '10k' }, ro);
	check('library_search readonly ok', () => { assert.equal(s.ok, true); assert.equal(s.items[0].uuid, 'dev-1'); });

	currentDocType = 1;
	const rej = await TOOLS.sch_place_component({ searchKey: '10k', x: 100, y: 100 }, ro);
	check('sch_place readonly reject', () => assert.equal(rej.ok, false));
	const placed = await TOOLS.sch_place_component({ searchKey: '10k', x: 100, y: 100, designator: 'R9', value: '10k' }, rw);
	check('sch_place write', () => { assert.equal(placed.ok, true); assert.equal(placed.component.primitiveId, 'sch-c1'); });
	const nf = await TOOLS.sch_place_component({ kind: 'net_flag', identification: 'Ground', net: 'GND', x: 0, y: 0 }, rw);
	check('sch net_flag', () => assert.equal(nf.ok, true));
	const wire = await TOOLS.sch_wire({ points: [[0, 0], [100, 0], [100, 100]], net: 'NET1' }, rw);
	check('sch_wire', () => assert.equal(wire.ok, true));
	const txt = await TOOLS.sch_text({ x: 0, y: 0, content: 'hello' }, rw);
	check('sch_text', () => assert.equal(txt.ok, true));
	const mod = await TOOLS.sch_modify({ kind: 'component', primitiveId: 'sch-c1', property: { x: 200 } }, rw);
	check('sch_modify', () => assert.equal(mod.ok, true));
	const del = await TOOLS.sch_delete({ kind: 'wire', primitiveIds: ['sch-w1'] }, rw);
	check('sch_delete', () => assert.equal(del.ok, true));
	const wrongDoc = await TOOLS.pcb_track({ points: [[0, 0], [100, 0]] }, rw);
	check('pcb_track wrong doc friendly', () => assert.equal(wrongDoc.ok, false));

	currentDocType = 3;
	const pc = await TOOLS.pcb_place_component({ searchKey: 'R0603', x: 500, y: 500 }, rw);
	check('pcb_place write', () => assert.equal(pc.ok, true));
	const tr = await TOOLS.pcb_track({ points: [[0, 0], [500, 0], [500, 500]], net: 'GND', layer: 'top', lineWidth: 10 }, rw);
	check('pcb_track 2 segments', () => { assert.equal(tr.ok, true); assert.equal(tr.segments.length, 2); });
	const via = await TOOLS.pcb_via({ net: 'GND', x: 500, y: 500 }, rw);
	check('pcb_via', () => assert.equal(via.ok, true));
	const pour = await TOOLS.pcb_pour({ points: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], net: 'GND' }, rw);
	check('pcb_pour+rebuild', () => { assert.equal(pour.ok, true); assert.equal(pour.rebuilt, 1); });
	const pad = await TOOLS.pcb_pad({ x: 0, y: 0, net: 'GND' }, rw);
	check('pcb_pad', () => assert.equal(pad.ok, true));
	const pt = await TOOLS.pcb_text({ text: 'Pi', x: 0, y: 0 }, rw);
	check('pcb_text', () => assert.equal(pt.ok, true));
	const pm = await TOOLS.pcb_modify({ kind: 'component', primitiveId: 'pcb-c1', property: { rotation: 90 } }, rw);
	check('pcb_modify', () => assert.equal(pm.ok, true));
	const pd = await TOOLS.pcb_delete({ kind: 'line', primitiveId: 'pcb-l1' }, rw);
	check('pcb_delete', () => assert.equal(pd.ok, true));
	const save = await TOOLS.document_save({ scope: 'both' }, rw);
	check('document_save', () => { assert.equal(save.sch, true); assert.equal(save.pcb, true); });
	const saveRej = await TOOLS.document_save({}, ro);
	check('document_save readonly reject', () => assert.equal(saveRej.ok, false));
	const imp = await TOOLS.import_changes({ target: 'pcb' }, rw);
	check('import_changes', () => assert.equal(imp.ok, true));
	const pr = await TOOLS.project_modify({ name: 'Renamed' }, rw);
	check('project_modify', () => assert.equal(pr.ok, true));
	const dr = await TOOLS.document_rename({ kind: 'pcb', uuid: 'doc-pcb', name: 'PCB2' }, rw);
	check('document_rename', () => assert.equal(dr.ok, true));
	const ar = await TOOLS.auto_route({ target: 'pcb', mode: 'route' }, rw);
	check('auto_route', () => assert.equal(ar.ok, true));
}

console.log(`\nall ${passed} mock checks passed`);
