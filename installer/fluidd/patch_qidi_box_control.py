#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Integrate box dryer control into Fluidd's "Control Box" card.

Reverse-engineered from the patched bundle (firmware 01.01.03.04):

  * Fluidd's Box component (class i0, render cce) builds its 16 slot items from
    save_variables (slot0..15, filament_slotN, color_slotN, vendor_slotN) through
    officiallFilasList.  On this firmware those legacy variables are all 0
    (slot0..15 = 0), so qdRawItems produced empty items and the patch's items
    getter only merged box_extras.filament_info when variables.slot[m] !== 0 —
    which never happens.  Result: "1A ?" labels and disabled buttons/selects.
  * The live source of truth is box_extras.boxes[N].filament_info[i]
    (filament_id, filament_str, vendor_str, color_rgb_str, filament_type,
    filament_per) and box_extras.boxes[0].box_inserted_N (1 = spool present in
    that slot; verified 2026-12-24, earlier note that it was always 0 was
    wrong).  filament_inserted_N has been 0 in every state seen.

This script therefore:
  1. adds a qdSlotPresent(n) method on the component (spool present per
     filament_info / runout_button) and rewires the item merge + the disabled
     gates from variables.slot[...] to qdSlotPresent;
  2. defines a small Vue component (qidi_box_dryer.js) that polls box_extras
     for dry_state / end_time / aht20_temp / aht20_humidity and sends
     BOX_START_DRYING / BOX_STOP_DRYING (verified on hardware), registers it in
     the Box component and renders it at the bottom of the same card — one
     unified Control Box card, Fluidd's own Vuetify look.

Runs after patch_fluidd_box.py.  Undo: patch_fluidd_box.py --restore.
"""
from __future__ import annotations

import hashlib
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import patch_fluidd_box as base  # noqa: E402

MARKER = "qdSlotPresent"
REV_PREFIX = "qdv2-6-qidibox-"


def sw_revision(js):
    """Service-worker revision derived from the patched bundle content."""
    return REV_PREFIX + hashlib.sha256(js.encode("utf-8")).hexdigest()[:10]


def _sub_once(js, old, new, label):
    found = js.count(old)
    if found != 1:
        base.fail("QIDI Box control: %s (expected 1, found %d): %s..." % (
            label, found, old[:80]))
    return js.replace(old, new, 1)


def patch_control(js):
    if MARKER in js:
        return None
    norm = base._norm_name(js)
    if not norm:
        base.fail("QIDI Box control: normaliser not found")
    names = base._resolve_components(js, norm)
    vbtn = re.findall(r'([\w$]+)=[\w$]+\.extend\(\)\.extend\(\{name:"v-btn"', js)
    vtf = re.findall(r'([\w$]+)=[\w$]+\.extend\(\)\.extend\(\{name:"v-text-field"', js)
    vsel = re.findall(r'([\w$]+)=[\w$]+\.extend\(\)\.extend\(\{name:"v-select"', js)
    if len(vbtn) != 1 or len(vtf) != 1 or len(vsel) != 1:
        base.fail("QIDI Box control: v-btn/v-text-field/v-select not resolved")
    needed = {
        "@@VROW@@": names.get("VRow"), "@@VCOL@@": names.get("VCol"),
        "@@V_ALERT@@": names.get("VAlert"), "@@V_BTN@@": vbtn[0],
        "@@V_TEXT_FIELD@@": vtf[0], "@@V_SELECT@@": vsel[0],
        "@@V_CHECKBOX@@": names.get("VCheckbox"),
    }
    missing = [k for k, v in needed.items() if not v]
    if missing:
        base.fail("QIDI Box control: unresolved components %s" % ", ".join(missing))

    # 1. presence helper on the Box class (right after boxCount getter, which sits
    #    next to the qdv2 members injected by patch_fluidd_box.py)
    anchor = "get boxCount(){return this.variables.boxCount}/*qdv2-"
    if js.count(anchor) != 1:
        base.fail("QIDI Box control: Box class anchor not found")
    helper = ("qdSlotEmpty(n){if(n<0||n>=16)return!1;"
              "const p=this.$store.state.printer.printer,"
              "bx=((p.box_extras||{}).boxes||[])[Math.floor(n/4)]||{};"
              "const k=\"box_inserted_\"+(n%4);"
              "if(!(k in bx))return!1;"
              "if(Number(bx[k]||0)===1)return!1;"
              "const ls=String((p.box_extras||{}).loaded_slot||"
              "((p.multi_color_controller||{}).box||{}).loaded_slot||\"\");"
              "return ls!==(\"slot\"+n)}"
              "qdSlotPresent(n){if(n<0||n>=16)return!1;"
              "const p=this.$store.state.printer.printer,"
              "bx=((p.box_extras||{}).boxes||[])[Math.floor(n/4)]||{},"
              "fi=(bx.filament_info||[])[n%4],"
              "st=p[\"box_stepper slot\"+n],"
              "k=\"box_inserted_\"+(n%4);"
              "if(k in bx){"
              "if(Number(bx[k]||0)===1)return!0;"
              "const ls=String((p.box_extras||{}).loaded_slot||"
              "((p.multi_color_controller||{}).box||{}).loaded_slot||\"\");"
              "return ls===(\"slot\"+n)}"
              "return!!(fi&&(fi.filament_id||fi.filament_str||fi.filament_type)||"
              "st&&st.runout_button===1)}"
              "qdSlotLoaded(n){if(!(n>=0&&n<16))return!1;"
              "const p=this.$store.state.printer.printer;"
              "return String((p.box_extras||{}).loaded_slot||"
              "((p.multi_color_controller||{}).box||{}).loaded_slot||\"\")===(\"slot\"+n)}"
              # Filament commands are physical flows: never during a print, a pause,
              # a dry cycle or another box task (docs/SAFETY.md).
              "qdBoxBusy(){const p=this.$store.state.printer.printer,"
              "mcc=p.multi_color_controller||{},task=mcc.task||{},op=mcc.operation||{};"
              "return!!(this.printerPrinting||this.printerPaused||this.isOperating"
              "||((p.box_extras||{}).boxes||[]).some(function(x){return Number(x.dry_state||0)!==0})"
              "||task.current_step||(task.current_queue&&task.current_queue.length)"
              "||op.box_button_state||op.operate_state)}"
              # AUTO groups spools by colour/filament/vendor: use the live identity,
              # and leave out spools whose identity is unknown.
              "get qdAutoItems(){return this.items.filter((it,n)=>it&&it.filament&&this.qdSlotPresent(n))"
              ".map(it=>({label:it.label,color:it.color,filament:it.filament,vendor:it.vendor,isRotating:!1}))}"
              "qdSlotText(n){const it=this.items[n]||{};"
              "if(this.qdSlotEmpty(n))return\"Empty\";"
              "let s=it.filament||\"?\";"
              "if(it.remaining_percent!=null)s+=\" \u00b7 \"+Math.round(Number(it.remaining_percent))+\"%\";"
              "return s}")
    js = js.replace(anchor, "get boxCount(){return this.variables.boxCount}" + helper +
                    "/*qdv2-", 1)

    # 2. items merge: use live filament_info whenever it carries data
    js = _sub_once(
        js,
        "if(fi&&t[m]&&this.variables.slot[m]!==0)t[m]=Object.assign({},t[m],this.qdFmt(fi))",
        "if(fi&&t[m]&&!this.qdSlotEmpty(m)&&(fi.filament_id||fi.filament_str||fi.filament_type))"
        "t[m]=Object.assign({},t[m],this.qdFmt(fi))",
        "items merge gate")

    # 3. AUTO dialog: live items instead of itemsCopy (legacy saved variables,
    #    where unresolved slots all share one blank identity)
    js = _sub_once(js, 't("BoxAuto",{attrs:{items:e.itemsCopy}',
                   't("BoxAuto",{attrs:{items:e.qdAutoItems}', "auto dialog items")

    # 4. disabled gates -> qdSlotPresent
    js = _sub_once(
        js, "disabled:e.printerPrinting||e.isOperating||!e.variables.slot[n]",
        "disabled:e.qdBoxBusy()||!e.qdSlotPresent(n)",
        "RFID button gate")
    js = _sub_once(
        js, "handleRfidClick(t){",
        'handleRfidClick(t){if(this.qdBoxBusy()){'
        'window.alert("Box is busy, drying, or the printer is not ready");return}',
        "RFID handler guard")
    gate = ("disabled:e.printerPrinting||e.isOperating||!e.variables.slot[e.selectIndex]"
            "||e.variables.slot[e.selectIndex]===0")
    if js.count(gate) != 3:
        base.fail("QIDI Box control: select/colour gates (expected 3, found %d)" % js.count(gate))
    # Slot 16 is the external (Rack) spool: always editable, qdEdit handles it.
    js = js.replace(gate, "disabled:e.printerPrinting||e.isOperating||!(e.selectIndex===16"
                          "||e.qdSlotPresent(e.selectIndex))||e.qdSlotEmpty(e.selectIndex)")

    # 4b. action buttons (EJECT/LOAD/UNLOAD): buttonStatus() is built on the legacy
    #     runout_button semantics (runout_button===0 == usable), which never holds on
    #     this firmware (all steppers report 1). Gate on live spool presence instead;
    #     LOAD is also blocked while filament is already in the extruder, UNLOAD
    #     unless the selected slot is the loaded one (as in the factory card).
    js = _sub_once(
        js, "disabled:e.printerPrinting||e.isOperating||e.buttonStatus[n-1]",
        "disabled:e.printerPrinting||e.printerPaused||e.isOperating"
        "||!e.qdSlotPresent(e.selectIndex)"
        "||!!((e.$store.state.printer.printer.box_extras||{}).boxes||[]).filter(function(x){return Number(x.dry_state)!==0}).length"
        "||(n===2&&!!((e.$store.state.printer.printer[\"filament_switch_sensor "
        "filament_switch_sensor\"]||{}).filament_detected))"
        "||(n===3&&!e.qdSlotLoaded(e.selectIndex))",
        "action button gate")

    # 4b2. guard LOAD/EJECT/UNLOAD in the handler itself: refuse while printing/
    #      paused, drying, or a box task is active; ask for confirmation on
    #      LOAD and EJECT.
    js = _sub_once(
        js,
        'handleButtonClick(t){const s=this.selectIndex;if(s===null){console.error("Invalid slot");return}'
        'const n=["EJECT_FILAMENT_CONTROL","LOAD_FILAMENT_CONTROL","UNLOAD_FILAMENT_CONTROL"];'
        'R.printerGcodeScript(`${n[t-1]} SLOT=${s}`)}',
        'handleButtonClick(t){const s=this.selectIndex;if(s===null){console.error("Invalid slot");return}'
        'if(this.qdBoxBusy()){'
        'window.alert("Box is busy, drying, or the printer is not ready");return}'
        'if(t===3&&!this.qdSlotLoaded(s)){'
        'window.alert("This slot is not the one loaded in the extruder");return}'
        'if(t===1||t===2){if(!window.confirm((t===1?"EJECT":"LOAD")+" filament on slot "+s+"?"))return}'
        'const n=["EJECT_FILAMENT_CONTROL","LOAD_FILAMENT_CONTROL","UNLOAD_FILAMENT_CONTROL"];'
        'R.printerGcodeScript(`${n[t-1]} SLOT=${s}`)}',
        "action button handler")

    # 4c. inventory % on every slot: qdFmt carries filament_per, the slot label
    #     renders "<filament> · <per>%" through qdSlotText(n).
    js = _sub_once(
        js,
        'return{color:c?"#"+c:"#00000000",filament:fi.filament_str||"",'
        'vendor:this.qdVendor(fi.vendor_str)}}',
        'return{color:c?"#"+c:"#00000000",filament:fi.filament_str||"",'
        'vendor:this.qdVendor(fi.vendor_str),remaining_percent:fi.filament_per}}',
        "qdFmt per")
    js = _sub_once(js, 'e._s(e.items[n].filament||"?")', 'e._s(e.qdSlotText(n))',
                   "slot label text")

    # 5. define the dryer component before the Box class decorator and register it
    with open(os.path.join(HERE, "qidi_box_dryer.js"), encoding="utf-8") as fh:
        dry = fh.read()
    for key, value in needed.items():
        dry = dry.replace(key, value)
    dry = dry.replace("@@NORM@@", norm)
    if "@@" in dry:
        base.fail("QIDI Box control: unresolved placeholder in qidi_box_dryer.js")
    m = re.search(r'[\w$]+=[\w$]+\(\[L\(\{components:\{HumidityIcon:[^}]*BoxConfig:', js)
    if not m:
        base.fail("QIDI Box control: Box class decorator not found")
    js = js[:m.start()] + dry.strip() + "\n" + js[m.start():]
    hd = js.find("HumidityDisplay:")
    mi = js.rfind("components:{", 0, hd) if hd >= 0 else -1
    mj = js.find("}", mi) if mi >= 0 else -1
    if mi < 0 or mj < 0:
        base.fail("QIDI Box control: Box component map not found")
    js = js[:mj] + ",QdBoxDryer:qdBoxDryerCard" + js[mj:]

    # 6. render the dryer strip inside the card, only in the normal slot view
    js = _sub_once(
        js,
        '),1)],1):e._e(),e.isConfig?t("BoxConfig"',
        '),1)],1):e._e(),e.isConfig||e.isAuto||e.isHumidityDisplay?e._e():'
        't("QdBoxDryer"),e.isConfig?t("BoxConfig"',
        "render insertion")
    return js


def main():
    import sys
    fdir, bundle = base.find_fluidd()
    bpath = os.path.join(fdir, bundle)
    if "--check" in sys.argv:
        # Build both stages in memory against the factory bundle and validate
        # that the control patch fits; change nothing.
        files = base.build(fdir, bundle)
        factory_js = files[0][1]
        staged_js = base.patch_bundle(factory_js)
        p2 = patch_control(staged_js)
        final_js = p2 if p2 is not None else staged_js
        if p2 is None:
            print("[OK] Control patch already present in staged bundle (revision %s)" % sw_revision(final_js))
        else:
            print("[OK] Dry check: both Material Box + Control Box patches fit (in memory; revision %s)." % sw_revision(final_js))
        return
    js = base.read_text(bpath)
    if "--check-patched" in sys.argv:
        print("[OK] Patched bundle present: %s" % ("qdv2-" in js))
        return
    patched = patch_control(js)
    final_js = patched if patched is not None else js
    if patched is None:
        print("[INFO] QIDI Box control (dryer in Control Box card) already present.")
    else:
        base.privileged_write(bpath, patched)
        print("[OK] Control Box card patched: live slot data + integrated dryer controls.")
    rev = sw_revision(final_js)
    swpath = os.path.join(fdir, "sw.js")
    if os.path.isfile(swpath):
        sw = base.read_text(swpath)
        new_sw, n = re.subn(r'"revision"\s*:\s*"qdv2-6-qidibox[^"]*"',
                            '"revision":"%s"' % rev, sw, count=1)
        if n == 0:
            print("[WARN] sw.js has no qdv2 revision entry; revision not updated (expected %s)" % rev)
        elif new_sw != sw:
            base.privileged_write(swpath, new_sw)
            print("[OK] sw.js revision set to %s" % rev)
        else:
            print("[INFO] sw.js revision already %s" % rev)
    print("[INFO] Reopen Fluidd (Ctrl+F5): dashboard card 'Control Box' now has the dryer strip.")


if __name__ == "__main__":
    main()
