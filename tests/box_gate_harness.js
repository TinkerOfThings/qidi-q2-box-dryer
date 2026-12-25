// Evaluates the button gates and Box methods of a really patched Fluidd bundle.
// Usage: node box_gate_harness.js <patched bundle> <case>
const fs = require('fs');
const assert = require('assert');
const src = fs.readFileSync(process.argv[2], 'utf8');

function gateBefore(marker) {
  const i = src.indexOf(marker);
  assert.ok(i > 0, 'click handler not found: ' + marker);
  const start = src.lastIndexOf('disabled:', i) + 'disabled:'.length;
  return new Function('e', 'n', 'return !!(' + src.slice(start, i) + ')');
}
const rfidGate = gateBefore('},on:{click:function(a){return e.handleRfidClick(n)}}');
const actionGate = gateBefore('},on:{click:function(i){return e.handleButtonClick(n)}}');
const editGates = [...src.matchAll(/disabled:([^{}]*?qdSlotEmpty\(e\.selectIndex\))/g)]
  .map((m) => new Function('e', 'return !!(' + m[1] + ')'));
const autoItems = new Function('e', 'return ' + /t\("BoxAuto",\{attrs:\{items:([^}]*)\}/.exec(src)[1]);

// All injected/changed members sit between these two anchors of the Box class.
function member(sig) {
  const i = src.indexOf(sig);
  if (i < 0) return '';
  let d = 0, j = i + sig.indexOf('{');
  const s = i;
  for (; j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}' && --d === 0) return src.slice(s, j + 1);
  }
}
const api = /([\w$]+)\.printerGcodeScript\(`\$\{n\[t-1\]\} SLOT=/.exec(src)[1];
const sigs = ['qdSlotEmpty(n){', 'qdSlotPresent(n){', 'qdSlotLoaded(n){', 'qdBoxBusy(){',
  'get qdAutoItems(){', 'handleButtonClick(t){const s=this.selectIndex;if(s===null){console.error("Invalid slot");return}if(this.qdBoxBusy',
  'handleRfidClick(t){'];
const sent = [], alerts = [];
const window = { alert: (m) => alerts.push(m), confirm: () => true };
const Box = new Function(api, 'window', 'return class{' + sigs.map(member).join('\n') + '}')(
  { printerGcodeScript: (c) => sent.push(c) }, window);

function vm(o) {
  o = o || {};
  const e = new Box();
  const box = { dry_state: 0, box_inserted_0: 1, box_inserted_1: 1, box_inserted_2: 0, box_inserted_3: 0 };
  Object.assign(e, {
    selectIndex: 0, printerPrinting: false, printerPaused: false, isOperating: false,
    variables: { slot: new Array(17).fill(0) }, items: [], itemsCopy: [],
    $store: { state: { printer: { printer: {
      box_extras: { boxes: [Object.assign(box, o.box)], loaded_slot: o.loaded || 'slot16' },
      multi_color_controller: { task: o.task || {}, operation: {}, box: {} }
    } } } }
  }, o.vm);
  return e;
}

const cases = {
  unload_only_loaded_slot() {
    const ok = vm({ loaded: 'slot0' });
    assert.strictEqual(actionGate(ok, 3), false, 'UNLOAD must work on the loaded slot');
    ok.handleButtonClick(3);
    assert.deepStrictEqual(sent, ['UNLOAD_FILAMENT_CONTROL SLOT=0']);
    for (const e of [vm({ loaded: 'slot0', vm: { selectIndex: 1 } }), vm(), vm({ vm: { selectIndex: 16 } })]) {
      sent.length = 0;
      assert.strictEqual(actionGate(e, 3), true, 'UNLOAD enabled for a slot that is not loaded');
      e.handleButtonClick(3);
      assert.deepStrictEqual(sent, []);
    }
    assert.strictEqual(actionGate(vm(), 1), false, 'EJECT unaffected');
    assert.strictEqual(actionGate(vm(), 2), false, 'LOAD unaffected');
  },
  rfid_blocked_when_busy() {
    const idle = vm();
    assert.strictEqual(rfidGate(idle, 0), false);
    idle.handleRfidClick(0);
    assert.deepStrictEqual(sent, ['READ_RFID SLOT=0']);
    const busy = { drying: vm({ box: { dry_state: 1 } }), paused: vm({ vm: { printerPaused: true } }),
      task: vm({ task: { current_step: 'BOX_LOAD' } }) };
    for (const [why, e] of Object.entries(busy)) {
      sent.length = 0;
      assert.strictEqual(rfidGate(e, 0), true, 'RFID enabled while ' + why);
      e.handleRfidClick(0);
      assert.deepStrictEqual(sent, [], 'READ_RFID sent while ' + why);
    }
  },
  rack_editable() {
    assert.strictEqual(editGates.length, 3);
    for (const g of editGates) {
      assert.strictEqual(g(vm({ vm: { selectIndex: 16 } })), false, 'Rack edit disabled');
      assert.strictEqual(g(vm({ vm: { selectIndex: 17 } })), true, 'nothing selected');
      assert.strictEqual(g(vm({ vm: { selectIndex: 2 } })), true, 'empty slot');
      assert.strictEqual(g(vm({ vm: { selectIndex: 16, printerPrinting: true } })), true);
    }
    for (const n of [1, 2, 3]) assert.strictEqual(actionGate(vm({ vm: { selectIndex: 16 } }), n), true);
  },
  auto_uses_live_identity() {
    const it = (label, filament, color, vendor) => ({ label, filament, color, vendor, isRotating: false });
    const blank = (l) => it(l, '', '#00000000', 'QIDI');
    const e = vm({ vm: {
      itemsCopy: [blank('1A'), blank('1B')],
      items: [it('1A', 'ABS', '#FAFAFA', 'QIDI'), it('1B', 'PETG', '#FF362D', 'QIDI'), it('1C', 'PLA', '#000000', 'QIDI')]
    } });
    assert.deepStrictEqual(autoItems(e).map((x) => x.label + x.filament), ['1AABS', '1BPETG']);
    // two spools of unknown identity are not interchangeable
    e.items = [blank('1A'), blank('1B')];
    assert.deepStrictEqual(autoItems(e), []);
  }
};
cases[process.argv[3]]();
console.log('ok');
