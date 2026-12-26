// Node harness for installer/fluidd/qidi_box_dryer.js (no browser/Vue needed).
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', 'installer', 'fluidd', 'qidi_box_dryer.js'), 'utf8');
const marker = 'var qdDryerOpts =';
const endMarker = 'var qdBoxDryerCard';
const a = src.indexOf(marker), b = src.indexOf(endMarker);
assert.ok(a >= 0 && b > a, 'qdDryerOpts block not found');
const opts = eval('(' + src.slice(a + marker.length, b).trim().replace(/;\s*$/, '') + ')');

global.QD_KEEP_API = 'http://192.168.1.10:8099';
const authSrc = /var qdAuth = (function[\s\S]*?\n\});/.exec(src);
global.qdAuth = authSrc ? eval('(' + authSrc[1] + ')') : undefined;
global.window = { confirm: () => true };
global.localStorage = { removeItem() {} };
if (!global.AbortController) {
  global.AbortController = class { constructor() { this.signal = {}; } abort() { this.aborted = true; } };
}

function adv(extra) {
  return Object.assign({
    auto_reload: true, roll: false, loaded_box_slot: null, loaded_label: '',
    occupied: [], presence_unknown: false, extruder_loaded: false, spares: [],
    pairs: [], low: [], task_step: '', task_paused: false
  }, extra || {});
}
function makeVm(overrides) {
  const vm = Object.assign({}, opts.data(), {
    box: { online: true, dry: 0, temp: 25, hum: 30, left: 0, target: 0 },
    ready: true, printing: false, rotation: false, dataAt: Date.now(), adv: adv()
  }, overrides || {});
  for (const [k, fn] of Object.entries(opts.methods)) vm[k] = fn.bind(vm);
  for (const [k, fn] of Object.entries(opts.computed)) Object.defineProperty(vm, k, { get: () => fn.call(vm) });
  vm.$nextTick = (cb) => cb();
  vm.$store = { state: { config: { apiUrl: '' } } };
  return vm;
}
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };

(async () => {
  // ---- startBlock validation & guards
  let vm = makeVm();
  assert.strictEqual(vm.startBlock(45, 1), null);
  assert.match(vm.startBlock(44, 1), /45-65/);
  assert.match(vm.startBlock(66, 1), /45-65/);
  assert.match(vm.startBlock(45.5, 1), /45-65/);
  assert.match(vm.startBlock(45, 0), /Hours must be 1-24/);
  assert.match(vm.startBlock(45, 25), /Hours must be 1-24/);
  assert.match(vm.startBlock(45, 1.5), /Hours must be 1-24/);
  vm.box.online = false; assert.strictEqual(vm.startBlock(45, 1), 'Box offline'); vm.box.online = true;
  vm.ready = false; assert.strictEqual(vm.startBlock(45, 1), 'Printer not ready'); vm.ready = true;
  vm.printing = true; assert.strictEqual(vm.startBlock(45, 1), 'Printer not ready'); vm.printing = false;
  vm.box.dry = 1; assert.match(vm.startBlock(45, 1), /already drying/); vm.box.dry = 0;
  vm.rotation = null; assert.match(vm.startBlock(45, 1), /rotation state unknown/);
  vm.rotation = true; vm.adv = adv({ occupied: ['1A'] });
  assert.match(vm.startBlock(45, 1), /spool rotation is on while filament 1A is loaded/);
  vm.rotation = false; vm.adv = null;
  assert.match(vm.startBlock(45, 1), /Box status unknown/);
  vm.adv = adv({ task_step: 'BOX_LOAD' });
  assert.match(vm.startBlock(45, 1), /Box task active/);
  vm.adv = adv(); vm.dataAt = Date.now() - 7000;
  assert.match(vm.startBlock(45, 1), /Status stale/);
  assert.strictEqual(vm.canStart, false);
  assert.strictEqual(vm.canStop, false);

  // ---- rotation fail-closed
  vm = makeVm({ adv: null });
  assert.strictEqual(vm.rotationBlocked, true);
  assert.strictEqual(vm.boxLoadedLabel, 'unknown');
  vm.adv = adv({ presence_unknown: true });
  assert.strictEqual(vm.rotationBlocked, true);
  vm.adv = adv({ occupied: ['1A'] });
  assert.strictEqual(vm.rotationBlocked, true);
  assert.strictEqual(vm.boxLoadedLabel, '1A');
  vm.adv = adv({ loaded_box_slot: 0, loaded_label: '1A' });
  assert.strictEqual(vm.rotationBlocked, true);
  assert.strictEqual(vm.boxLoadedLabel, '1A');
  vm.adv = adv({ extruder_loaded: true });
  assert.strictEqual(vm.rotationBlocked, true);
  assert.strictEqual(vm.boxLoadedLabel, 'extruder');
  vm.adv = adv();
  assert.strictEqual(vm.rotationBlocked, false);

  // ---- onRotToggle refuses when blocked, sends when allowed
  vm = makeVm({ adv: adv({ occupied: ['1A'] }), rotation: false });
  let sends = [];
  vm.send = (cmd, msg) => sends.push({ cmd, msg });
  vm.onRotToggle(true);
  assert.strictEqual(vm.rotation, false);
  assert.strictEqual(sends.length, 0);
  assert.match(vm.msg, /Spool rotation blocked: filament is loaded in 1A/);
  assert.strictEqual(vm.bad, true);
  vm.adv = adv();
  vm.onRotToggle(true);
  assert.strictEqual(vm.rotation, true);
  assert.strictEqual(sends.length, 1);
  assert.strictEqual(sends[0].cmd, 'SAVE_VARIABLE VARIABLE=box_drying_roll_enable VALUE=1');

  // ---- START: confirm false does nothing; invalid input blocked pre-confirm
  vm = makeVm({ th: 45, hh: 1, keepDry: true });
  let confirmCalls = 0, refreshCalls = 0, startSends = [], posts = [];
  global.window.confirm = () => { confirmCalls++; return false; };
  vm.refresh = () => { refreshCalls++; return Promise.resolve(); };
  vm.sendP = (cmd) => { startSends.push(cmd); return Promise.resolve(true); };
  vm.keepPost = (body) => posts.push(body);
  vm.doStart();
  assert.strictEqual(confirmCalls, 1);
  assert.strictEqual(refreshCalls, 0);
  assert.strictEqual(startSends.length, 0);
  vm.th = 44; global.window.confirm = () => { confirmCalls++; return true; };
  vm.doStart();
  assert.strictEqual(confirmCalls, 1, 'invalid target must not open confirm');
  assert.match(vm.msg, /45-65/);

  // ---- START: state changes during the confirm dialog => second guard blocks send
  vm = makeVm({ th: 45, hh: 1, keepDry: true });
  refreshCalls = 0; startSends = []; posts = [];
  global.window.confirm = () => true;
  vm.refresh = (force) => { refreshCalls++; assert.strictEqual(force, true); vm.printing = true; return Promise.resolve(true); };
  vm.sendP = (cmd) => { startSends.push(cmd); return Promise.resolve(true); };
  vm.keepPost = (body) => posts.push(body);
  vm.doStart();
  await flush();
  assert.strictEqual(refreshCalls, 1);
  assert.match(vm.msg, /Printer not ready/);
  assert.strictEqual(startSends.length, 0);
  assert.strictEqual(posts.length, 0);

  // ---- START success: re-query, send ints, arm keep-dry only after ok
  vm = makeVm({ th: 45, hh: 1, keepDry: true, keepTemp: 55, keepHours: 12 });
  startSends = []; posts = [];
  global.window.confirm = () => true;
  vm.refresh = () => Promise.resolve(true);
  vm.sendP = (cmd) => { startSends.push(cmd); return Promise.resolve(true); };
  vm.keepPost = (body) => posts.push(body);
  vm.doStart();
  await flush();
  assert.deepStrictEqual(startSends, ['BOX_START_DRYING BOX=1 TIME=1 TEMP=45']);
  assert.deepStrictEqual(posts, [{ enabled: true, armed: true, temp: 45, hours: 1 }]);
  assert.strictEqual(vm.keepTemp, 45);
  assert.strictEqual(vm.keepHours, 1);

  // ---- STOP: always disarms keep-dry, even if local state says off
  vm = makeVm({ keepArmed: false, keepDry: false, box: { online: true, dry: 1, temp: 45, hum: 30 } });
  startSends = []; posts = [];
  global.window.confirm = () => true;
  vm.sendP = (cmd) => { startSends.push(cmd); return Promise.resolve(true); };
  vm.keepPost = (body, quiet) => posts.push({ body, quiet });
  vm.doStop();
  assert.strictEqual(vm.keepArmed, false);
  assert.deepStrictEqual(posts, [{ body: { enabled: false }, quiet: true }]);
  assert.deepStrictEqual(startSends, ['BOX_STOP_DRYING BOX=1']);
  startSends = []; posts = [];
  global.window.confirm = () => false;
  vm.doStop();
  assert.strictEqual(posts.length, 0);
  assert.strictEqual(startSends.length, 0);

  // ---- refresh: single in-flight poll, sequence guard, parses status/keepdry
  vm = makeVm();
  let calls = [], resolveMain;
  const statusBody = { result: { status: {
    box_extras: { boxes: [{ is_online: true, aht20_temp: 27.5, aht20_humidity: 19, dry_state: 0,
      box_target_temp: 0, box_inserted_0: 1, box_inserted_1: 0, box_inserted_2: 0, box_inserted_3: 0,
      filament_info: [] }], loaded_slot: 'slot16' },
    multi_color_controller: { task: {}, operation: {}, box: {} },
    webhooks: { state: 'ready' }, print_stats: { state: 'standby' },
    save_variables: { variables: { box_drying_roll_enable: 0 } },
    'filament_switch_sensor filament_switch_sensor': { filament_detected: false }
  } } };
  global.fetch = (url, o) => {
    calls.push(String(url));
    if (String(url).includes('/api/keepdry')) {
      return Promise.resolve({ json: () => Promise.resolve({ enabled: true, armed: false, temp: 45, hours: 1, last_msg: 'ok' }) });
    }
    return new Promise((res) => { resolveMain = res; });
  };
  const p1 = vm.refresh();
  const p2 = vm.refresh();
  assert.strictEqual(calls.length, 1, 'second refresh must reuse in-flight request');
  assert.strictEqual(p1, p2);
  resolveMain({ json: () => Promise.resolve(statusBody) });
  await p1; await flush();
  assert.strictEqual(calls.length, 2);
  assert.ok(calls[1].includes('/api/keepdry'));
  assert.strictEqual(vm.box.temp, 27.5);
  assert.strictEqual(vm.ready, true);
  assert.strictEqual(vm.printing, false);
  assert.strictEqual(vm.rotation, false);
  assert.deepStrictEqual(vm.adv.occupied, ['1A']);
  assert.strictEqual(vm.rotationBlocked, true);
  assert.strictEqual(vm.keepDry, true);
  assert.strictEqual(vm.keepOffline, false);
  assert.strictEqual(vm.polling, false);


  // ---- loadPresets: parses drying.conf style lines, filters bad rows, clamps hours
  vm = makeVm();
  const conf = [
    '; comment', '# comment', '',
    'PETG 70 55 720',
    'PLA 60 45 10',
    'ABS 70 65 1800',
    'BAD 60 40 60',
    'ZERO 60 50 0',
    'PETG 70 50 60',
    'SHORT 60 55'
  ].join('\n');
  global.fetch = (url) => {
    assert.ok(String(url).includes('/server/files/config/drying.conf'));
    return Promise.resolve({ ok: true, text: () => Promise.resolve(conf) });
  };
  vm.loadPresets();
  await flush();
  assert.deepStrictEqual(vm.presets, [['PETG', 55, 12], ['PLA', 45, 1], ['ABS', 65, 24]]);
  assert.strictEqual(vm.presetsFromFile, true);
  vm.applyPreset('PETG');
  assert.strictEqual(vm.th, 55);
  assert.strictEqual(vm.hh, 12);
  assert.match(vm.msg, /Preset PETG: 55 °C, 12 h/);
  var vmFail = makeVm();
  global.fetch = () => Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('') });
  vmFail.loadPresets();
  await flush();
  assert.strictEqual(vmFail.presetsFromFile, false);
  assert.strictEqual(vmFail.presets.length, 7); // built-in fallback unchanged

  // ---- keepPost error handling (normal shows msg; quiet keeps msg but records error)
  vm = makeVm({ msg: 'before' });
  global.fetch = () => Promise.reject(new Error('boom'));
  vm.keepPost({ enabled: true });
  await flush();
  assert.strictEqual(vm.keepOffline, true);
  assert.match(vm.keepError, /keep-dry NUC error: boom/);
  assert.strictEqual(vm.msg, vm.keepError);
  assert.strictEqual(vm.bad, true);
  vm = makeVm({ msg: 'before' });
  global.fetch = () => Promise.reject(new Error('down'));
  vm.keepPost({ armed: false }, true);
  await flush();
  assert.strictEqual(vm.keepOffline, true);
  assert.match(vm.keepError, /keep-dry NUC error: down/);
  assert.strictEqual(vm.msg, 'before');
  assert.strictEqual(vm.bad, false);

  // ---- onKeepToggle: asks, then follows humidity with the chosen temperature
  let kp = [], keepAsked = [];
  const keepVm = (over, answer = true) => {
    vm = makeVm(over); kp = []; keepAsked = [];
    vm.keepPost = (body) => { kp.push(body); return Promise.resolve(true); };
    global.window.confirm = (m) => { keepAsked.push(m); return answer; };
  };
  keepVm({ th: 45, hh: 12, keepTemp: 60, humOn: 40, humOff: 15 });
  vm.onKeepToggle(true);
  assert.deepStrictEqual(kp, [{ enabled: true, armed: true, temp: 45, hours: 12, hum_on: 40, hum_off: 15 }]);
  assert.match(keepAsked[0], /45 °C.*40 %.*15 %/s);
  assert.strictEqual(vm.keepDry, true);
  vm.onKeepToggle(false);
  assert.deepStrictEqual(kp[1], { enabled: false });
  assert.strictEqual(vm.keepDry, false);
  // while drying, the running temperature is used
  keepVm({ box: { online: true, dry: 1, target: 55 }, th: 45, hh: 12 });
  vm.onKeepToggle(true);
  assert.strictEqual(kp[0].temp, 55);
  // Cancel leaves it off; a spool that is too sensitive is named
  keepVm({ th: 60, hh: 12, adv: adv({ spools: [{ label: '1A', id: 'QFA00', material: 'PLA', name: 'PLA Basic' }] }) }, false);
  vm.onKeepToggle(true);
  assert.match(keepAsked[0], /too hot for 1A PLA Basic/);
  assert.deepStrictEqual(kp, []);
  assert.strictEqual(vm.keepDry, false);
  // invalid settings never reach the monitor
  for (const over of [{ th: 70 }, { hh: 0 }, { humOn: 90 }, { humOn: 20, humOff: 15 }, { humOff: 2 }]) {
    keepVm(Object.assign({ th: 45, hh: 12 }, over));
    vm.onKeepToggle(true);
    assert.deepStrictEqual(kp, [], JSON.stringify(over));
    assert.strictEqual(vm.keepDry, false);
    assert.strictEqual(vm.bad, true);
  }
  // rotation does not prevent keep-dry
  keepVm({ th: 45, hh: 12, rotation: true, adv: adv({ occupied: ['1A'] }) });
  vm.onKeepToggle(true);
  assert.strictEqual(kp.length, 1);
  // choosing a filament while keep-dry is on changes its temperature, after asking
  keepVm({ keepDry: true, keepArmed: true, keepTemp: 60, th: 60, hh: 12 });
  vm.applyPreset('PLA');
  assert.deepStrictEqual(kp, [{ temp: 45, hours: 12 }]);
  keepVm({ keepDry: true, keepArmed: true, keepTemp: 45, th: 45, hh: 12 }, false);
  vm.applyPreset('PETG');
  assert.deepStrictEqual(kp, []);
  // levels: changed at once while keep-dry is on, only remembered while off
  keepVm({ keepDry: true, keepArmed: true, humOn: 40, humOff: 15 });
  vm.setLevel('humOn', '50');
  assert.deepStrictEqual(kp, [{ hum_on: 50, hum_off: 15 }]);
  vm.setLevel('humOff', '45');
  assert.strictEqual(kp.length, 1);
  assert.match(vm.msg, /10 below/);
  keepVm({ keepDry: false });
  vm.setLevel('humOff', '20');
  assert.strictEqual(vm.humOff, 20);
  assert.deepStrictEqual(kp, []);
  // the running keep-dry temperature counts for the warning even if the field says less
  vm = makeVm({ th: 45, keepDry: true, keepArmed: true, keepTemp: 60,
    adv: adv({ spools: [{ label: '1A', id: 'QFA00', material: 'PLA', name: 'PLA Basic' }] }) });
  assert.match(vm.hotWarning, /60 °C is too hot for 1A/);
  vm = makeVm({ keepDry: true, keepArmed: true, keepTemp: 45, humOn: 40, humOff: 15 });
  assert.strictEqual(vm.keepLabel, 'Keep dry: 45 °C, heat on at 40 %, off at 15 % (on)');

  vm = makeVm({ keepDry: false, keepMsg: 'disarmed: is the lid open?' });
  assert.match(vm.advancedLabel, /keep-dry stopped: is the lid open\?/);
  vm = makeVm({ keepDry: true, keepArmed: true, keepMsg: 'paused: printer is printing' });
  assert.match(vm.advancedLabel, /paused: printer is printing/);

  // ---- refresh: offline network keeps previous values; keepdry failure sets offline flag
  vm = makeVm({ box: { online: true, dry: 0, temp: 25, hum: 30 }, dataAt: 123 });
  global.fetch = () => Promise.reject(new Error('offline'));
  await vm.refresh();
  await flush();
  assert.strictEqual(vm.box.temp, 25);
  assert.strictEqual(vm.dataAt, 123);
  assert.strictEqual(vm.polling, false);
  vm = makeVm({ keepDry: true, keepArmed: true });
  global.fetch = (url) => {
    if (String(url).includes('/api/keepdry')) return Promise.reject(new Error('cors'));
    return Promise.resolve({ json: () => Promise.resolve(statusBody) });
  };
  await vm.refresh();
  await flush();
  assert.strictEqual(vm.keepOffline, true);
  assert.strictEqual(vm.keepDry, true);
  assert.strictEqual(vm.keepArmed, true);
  assert.strictEqual(vm.box.temp, 27.5);


  // ---- START: a failed re-query must not pass on the old idle status
  vm = makeVm({ th: 45, hh: 1 });
  startSends = [];
  global.window.confirm = () => true;
  global.fetch = () => Promise.reject(new Error('wifi'));
  vm.sendP = (cmd) => { startSends.push(cmd); return Promise.resolve(true); };
  vm.doStart();
  await flush();
  assert.deepStrictEqual(startSends, [], 'START sent although the re-query failed');
  assert.match(vm.msg, /re-check/);
  assert.strictEqual(vm.bad, true);

  // ---- STOP: failed disarm => persistent warning until a poll confirms disarmed
  const keepReply = (armed) => Promise.resolve({ ok: true, json: () => Promise.resolve({ enabled: true, armed, temp: 45, hours: 1, last_msg: '' }) });
  let keepArmedOnNuc = true;
  vm = makeVm({ keepDry: true, keepArmed: true, box: { online: true, dry: 1, temp: 45, hum: 30 } });
  global.fetch = (url, o) => {
    if (String(url).includes('/api/keepdry')) return o && o.method === 'POST' ? Promise.reject(new Error('down')) : keepReply(keepArmedOnNuc);
    if (String(url).includes('/gcode/script')) return Promise.resolve({ ok: true, text: () => Promise.resolve('') });
    return Promise.resolve({ json: () => Promise.resolve(statusBody) });
  };
  vm.doStop();
  await flush();
  assert.strictEqual(vm.disarmFailed, true, 'failed disarm not flagged');
  await vm.refresh(); await flush();
  assert.strictEqual(vm.disarmFailed, true, 'warning cleared while NUC is still armed');
  keepArmedOnNuc = false;
  await vm.refresh(); await flush();
  assert.strictEqual(vm.disarmFailed, false);

  // ---- keep-dry poll: independent of printer polls, one in flight, real timeout
  vm = makeVm({ keepDry: true, keepArmed: true });
  let keepCalls = 0, keepFail;
  global.fetch = (url) => {
    if (String(url).includes('/api/keepdry')) { keepCalls++; return new Promise((_, rej) => { keepFail = rej; }); }
    return Promise.resolve({ json: () => Promise.resolve(statusBody) });
  };
  for (let i = 0; i < 3; i++) { await vm.refresh(); await flush(); }
  assert.strictEqual(keepCalls, 1, 'hung keep-dry requests pile up');
  keepFail(new Error('host unreachable')); await flush();
  assert.strictEqual(vm.keepOffline, true, 'late failure was discarded');
  assert.doesNotMatch(vm.advancedLabel, /keep-dry armed/);
  await vm.refresh(); await flush();
  assert.strictEqual(keepCalls, 2);
  const realSetTimeout = global.setTimeout;
  let aborted = false;
  global.setTimeout = (fn, ms) => realSetTimeout(fn, Math.min(ms, 5));
  vm = makeVm();
  global.fetch = (url, o) => String(url).includes('/api/keepdry')
    ? new Promise((_, rej) => { o.signal.addEventListener('abort', () => { aborted = true; rej(new Error('aborted')); }); })
    : Promise.resolve({ json: () => Promise.resolve(statusBody) });
  await vm.refresh();
  await new Promise((r) => realSetTimeout(r, 60));
  global.setTimeout = realSetTimeout;
  assert.ok(aborted, 'keep-dry request has no timeout of its own');
  assert.strictEqual(vm.keepOffline, true);

  // ---- a poll that started before a keep-dry change must not overwrite it
  vm = makeVm();
  let answerOld;
  global.fetch = (url, o) => {
    if (o && o.method === 'POST') return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, keepdry: { enabled: true, armed: true } }) });
    if (String(url).includes('/api/keepdry')) return new Promise((r) => { answerOld = r; });
    return Promise.resolve({ json: () => Promise.resolve(statusBody) });
  };
  await vm.refresh(); await flush();
  vm.disarmFailed = true;
  vm.keepPost({ enabled: true, armed: true }); await flush();
  assert.strictEqual(vm.disarmFailed, false, 'deliberate re-arm must clear the warning');
  answerOld({ json: () => Promise.resolve({ enabled: false, armed: false }) }); await flush();
  assert.strictEqual(vm.keepArmed, true);

  // ---- multi-printer: requests follow the selected instance; keep-dry (which
  //      controls the printer serving this page) stays out of it
  global.window.location = { href: 'http://printer-a/', hostname: 'printer-a' };
  vm = makeVm({ th: 45, hh: 1, keepDry: true });
  vm.$store.state.config.apiUrl = 'http://printer-b:7125';
  let urls = [];
  global.fetch = (url) => {
    urls.push(String(url));
    return Promise.resolve({ ok: true, text: () => Promise.resolve(''), json: () => Promise.resolve(statusBody) });
  };
  await vm.refresh(); await flush();
  await vm.sendP('BOX_STOP_DRYING BOX=1', 'x');
  assert.strictEqual(urls.length, 2);
  for (const u of urls) assert.ok(u.startsWith('http://printer-b:7125/printer/'), u);
  urls = [];
  vm.doStart(); await flush(); vm.doStop(); await flush();
  assert.strictEqual(urls.filter((u) => u.includes('gcode/script')).length, 2);
  assert.strictEqual(urls.filter((u) => u.includes('keepdry')).length, 0);
  vm.$store.state.config.apiUrl = 'http://printer-a:7125';
  assert.strictEqual(vm.keepAvailable, true);


  // ---- filament temperature limits (QIDI's drying temperature per filament)
  const spool = (label, id, material, name) => ({ label, id, material, name });
  const pla = spool('1A', 'QFA00', 'PLA', 'PLA Basic'), abs = spool('1B', 'QFB91', 'ABS', 'ABS');
  vm = makeVm({ th: 60, hh: 1, adv: adv({ spools: [pla, abs] }) });
  assert.match(vm.tempHint, /^At 60 °C/);
  assert.match(vm.tempHint, /remove PLA, PLA-CF, PAHT support/);
  assert.match(vm.tempHint, /fine for .*ABS.*PETG/);
  assert.match(vm.hotWarning, /60 °C is too hot for 1A PLA Basic \(max 45 °C\)/);
  assert.match(vm.hotWarning, /[Rr]emove it or set 45 °C/);
  assert.doesNotMatch(vm.hotWarning, /1B/);
  vm.th = '45';
  assert.strictEqual(vm.hotWarning, '');
  assert.doesNotMatch(vm.tempHint, /remove/);
  vm.th = 60; vm.adv = adv({ spools: [abs] });
  assert.strictEqual(vm.hotWarning, '');
  vm.adv = adv({ spools: [spool('1C', '', 'MYSTERY', 'X')] });
  assert.match(vm.hotWarning, /1C X.*limit unknown/);
  vm.adv = null; assert.strictEqual(vm.hotWarning, '');
  // while drying, the running temperature counts, not the input field
  vm = makeVm({ th: 45, box: { online: true, dry: 1, target: 60 }, adv: adv({ spools: [pla] }) });
  assert.match(vm.hotWarning, /60 °C is too hot for 1A/);
  // the firmware's own list wins over the built-in one
  vm = makeVm({ th: 60, adv: adv({ spools: [spool('1A', 'QF1', 'PLA', 'PLA-HT'), spool('1B', 'QF2', 'NEWMAT', 'New')] }) });
  global.fetch = (url) => {
    assert.ok(String(url).endsWith('/server/files/config/.qidi_filaments/filament-0.4.json'), url);
    return Promise.resolve({ ok: true, json: () => Promise.resolve({
      a: { type: 'PLA', filament_id: 'QF1', filament_dev_ams_drying_temperature: ['60', '60'] },
      b: { type: 'NEWMAT', filament_id: 'QF2', filament_dev_ams_drying_temperature: ['50', '50'] },
      c: { type: 'BROKEN', filament_id: 'QF3' } }) });
  };
  vm.loadLimits(); await flush();
  assert.match(vm.hotWarning, /1B New \(max 50 °C\)/);
  assert.doesNotMatch(vm.hotWarning, /1A/);
  assert.match(vm.tempHint, /NEWMAT/);
  assert.doesNotMatch(vm.tempHint, /BROKEN/);

  // ---- START names the spools to remove; spool changes during the dialog stop it
  const plaStatus = JSON.parse(JSON.stringify(statusBody));
  plaStatus.result.status.box_extras.boxes[0].filament_info =
    [{ filament_id: 'QFA00', filament_type: 'PLA', filament_str: 'PLA Basic' }];
  let asked = [];
  const tryStart = async (over, answer) => {
    vm = makeVm(Object.assign({ hh: 1 }, over)); startSends = []; asked = [];
    global.window.confirm = (m) => { asked.push(m); return answer; };
    global.fetch = () => Promise.resolve({ json: () => Promise.resolve(plaStatus) });
    vm.sendP = (cmd) => { startSends.push(cmd); return Promise.resolve(true); };
    vm.doStart(); await flush();
  };
  await tryStart({ th: 60, adv: adv({ spools: [pla] }) }, false);
  assert.match(asked[0], /too hot for 1A PLA Basic/);
  assert.match(asked[0], /anyway/);
  assert.deepStrictEqual(startSends, []);
  await tryStart({ th: 60, adv: adv({ spools: [pla] }) }, true);
  assert.deepStrictEqual(startSends, ['BOX_START_DRYING BOX=1 TIME=1 TEMP=60']);
  await tryStart({ th: 45, adv: adv({ spools: [pla] }) }, true);
  assert.doesNotMatch(asked[0], /too hot/);
  assert.strictEqual(startSends.length, 1);
  await tryStart({ th: 60, adv: adv({ spools: [] }) }, true); // PLA inserted during the dialog
  assert.deepStrictEqual(startSends, []);
  assert.match(vm.msg, /too hot for 1A/);

  // ---- a preset never exceeds its own filament's limit
  vm = makeVm();
  vm.applyPreset('PLA');
  assert.strictEqual(vm.th, 45);
  vm.applyPreset('PETG');
  assert.strictEqual(vm.th, 60);

  // ---- Fluidd login: sent to the printer only, renewed when it runs out
  {
    const stored = { 'user-token-abc': 'tok1' };
    global.localStorage = { removeItem() {}, getItem: (k) => (k in stored ? stored[k] : null) };
    let expiring = false, actions = [];
    const store = {
      state: { config: { apiUrl: 'http://192.168.1.20:7125' } },
      getters: { 'config/getTokenKeys': { 'user-token': 'user-token-abc' } },
      dispatch: (n) => {
        actions.push(n);
        if (n === 'auth/checkToken') return Promise.resolve(expiring);
        stored['user-token-abc'] = 'tok2'; expiring = false;
        return Promise.resolve('tok2');
      }
    };
    global.window = { confirm: () => true, location: { href: 'http://192.168.1.20/', hostname: '192.168.1.20' } };
    let calls = [], answer = () => ({ ok: true, status: 200, json: () => Promise.resolve({}), text: () => Promise.resolve('') });
    global.fetch = (url, o) => { calls.push({ url: String(url), auth: ((o && o.headers) || {}).Authorization, o }); return Promise.resolve(answer(url)); };
    vm = makeVm(); vm.$store = store;
    vm.refresh(); await flush(); await flush();
    vm.loadPresets(); vm.loadLimits(); vm.refreshKeep(); vm.keepPost({ enabled: false }, true);
    await vm.sendP('BOX_STOP_DRYING BOX=1', 'ok'); await flush();
    const printer = calls.filter((c) => c.url.includes(':7125')), nuc = calls.filter((c) => c.url.includes(':8099'));
    assert.strictEqual(printer.length, 4);
    printer.forEach((c) => assert.strictEqual(c.auth, 'Bearer tok1', c.url));
    assert.ok(nuc.length >= 2);
    nuc.forEach((c) => assert.ok(!JSON.stringify(c).includes('tok1'), 'login sent to the monitor'));
    assert.strictEqual(printer.filter((c) => c.url.includes('gcode/script'))[0].o.method, 'POST');

    // about to run out: renewed first, then used
    expiring = true; calls = []; actions = [];
    await vm.sendP('BOX_STOP_DRYING BOX=1', 'ok');
    assert.deepStrictEqual(actions, ['auth/checkToken', 'auth/refreshTokens']);
    assert.strictEqual(calls[0].auth, 'Bearer tok2');

    // refused: says so, never reports success, keeps the last known box state
    answer = () => ({ ok: false, status: 401, json: () => Promise.resolve({ error: { message: 'Unauthorized' } }), text: () => Promise.resolve('{"error":{"message":"Unauthorized"}}') });
    const box = vm.box = { online: true, dry: 1 };
    assert.strictEqual(await vm.sendP('BOX_STOP_DRYING BOX=1', 'ok'), false);
    assert.match(vm.msg, /log in to Fluidd/i); assert.strictEqual(vm.bad, true);
    vm.polling = false;
    assert.strictEqual(await vm.refresh(), false);
    assert.strictEqual(vm.box, box);
    assert.strictEqual(vm.needLogin, true);
    assert.match(vm.stateLabel, /log in to Fluidd/i);

    // logged in again: status is back and the lists missed meanwhile are loaded
    answer = (url) => ({ ok: true, status: 200, json: () => Promise.resolve(String(url).includes('objects/query') ? { result: { status: {} } } : {}), text: () => Promise.resolve('') });
    calls = [];
    await vm.refresh(); await flush();
    assert.strictEqual(vm.needLogin, false);
    assert.ok(calls.some((c) => c.url.includes('drying.conf')) && calls.some((c) => c.url.includes('filament-0.4.json')));

    // renewing the login must not hang the card
    store.dispatch = () => Promise.reject(new Error('down')); calls = [];
    await vm.sendP('X', 'ok');
    assert.strictEqual(calls[0].auth, 'Bearer tok2');

    // nobody logged in: no header, works as before
    delete stored['user-token-abc']; calls = [];
    await vm.sendP('X', 'ok');
    assert.strictEqual(calls[0].auth, undefined);
  }

  console.log('card harness: all assertions passed');
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
