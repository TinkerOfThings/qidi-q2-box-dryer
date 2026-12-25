#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Read-only discovery capture for the QIDI Q2 + QIDI Box.

Writes raw JSON into investigation/ (never sends G-code). The files contain
serial numbers and network details of your printer: do not publish them. Usage:
    python3 tools/probe.py --host <printer address> [--out investigation]
"""
import argparse
import json
import os
import time
import urllib.parse
import urllib.request

OBJECTS = [
    "box_extras", "multi_color_controller", "box485", "ai_func_manager",
    "aht20_f heater_box1", "heater_generic heater_box1",
    "temperature_sensor heater_temp_a_box1", "temperature_sensor heater_temp_b_box1",
    "box_heater_fan heater_fan_a_box1", "box_heater_fan heater_fan_b_box1",
    "box_stepper slot0", "box_stepper slot1", "box_stepper slot2", "box_stepper slot3",
    "save_variables", "print_stats", "webhooks",
]
FILES = [
    "printer.cfg", "box.cfg", "drying.conf", "moonraker.conf", "saved_variables.cfg",
    "officiall_filas_list.cfg", "MCU_ID.cfg", "klipper-macros-qd/gcode_macro.cfg",
]


def get(url, timeout=20):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return r.read()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", required=True)
    ap.add_argument("--port", default="7125")
    ap.add_argument("--out", default="investigation")
    a = ap.parse_args()
    base = "http://%s:%s" % (a.host, a.port)
    cfg_dir = os.path.join(a.out, "config")
    api_dir = os.path.join(a.out, "api")
    os.makedirs(cfg_dir, exist_ok=True)
    os.makedirs(api_dir, exist_ok=True)
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

    simple = {
        "server_info": "/server/info",
        "printer_info": "/printer/info",
        "system_info": "/machine/system_info",
        "objects_list": "/printer/objects/list",
        "gcode_help": "/printer/gcode/help",
    }
    for name, path in simple.items():
        ok = True
        try:
            data: dict = json.loads(get(base + path))
        except Exception as e:  # keep going, record the failure
            data = {"error": str(e)}
            ok = False
        with open(os.path.join(api_dir, name + ".json"), "w") as f:
            json.dump(data, f, indent=1, sort_keys=True)
        print("%-14s %s" % (name, "ok" if ok else data["error"]))

    qs = "&".join(urllib.parse.quote(o, safe="") + "=" for o in OBJECTS)
    try:
        snap = json.loads(get(base + "/printer/objects/query?" + qs))
    except Exception as e:
        snap = {"error": str(e)}
    snap["_captured_at"] = stamp
    with open(os.path.join(api_dir, "query.json"), "w") as f:
        json.dump(snap, f, indent=1, sort_keys=True)
    st = snap.get("result", {}).get("status", {})
    b = ((st.get("box_extras") or {}).get("boxes") or [{}])[0]
    print("box online=%s temp=%s hum=%s target=%s dry_state=%s end_time=%s" % (
        b.get("is_online"), b.get("aht20_temp"), b.get("aht20_humidity"),
        b.get("box_target_temp"), b.get("dry_state"), b.get("end_time")))

    for name in FILES:
        try:
            raw = get(base + "/server/files/config/" + urllib.parse.quote(name, safe=""))
            with open(os.path.join(cfg_dir, name.replace("/", "_")), "wb") as f:
                f.write(raw)
            print("cfg %-40s %d B" % (name, len(raw)))
        except Exception as e:
            print("cfg %-40s ERROR %s" % (name, e))


if __name__ == "__main__":
    main()
