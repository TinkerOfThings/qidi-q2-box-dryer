// SPDX-License-Identifier: GPL-3.0-or-later
// Address of the printer-monitor service that runs keep-dry. Edit before installing;
// without it the rest of the card still works and keep-dry shows as offline.
var QD_KEEP_API = "http://MONITOR-IP:8099";
/* QIDI Box dryer strip, rendered INSIDE Fluidd's "Control Box" card (Box component).
 * Injected by patch_qidi_box_control.py; at-placeholders become minified identifiers.
 * Talks to Moonraker of the printer selected in Fluidd, commands verified
 * on hardware: BOX_START_DRYING BOX=1 TIME=<int h> TEMP=<int °C>, BOX_STOP_DRYING BOX=1.
 */
var qdDryerRender = function () {
  var e = this, t = e._self._c;
  return e._self._setupProxy, t("div", { staticClass: "pt-1 pb-2" }, [
    t("div", { staticClass: "px-4 text-caption pb-1" }, [
      e._v("Box dryer · "), t("b", [e._v(e._s(e.stateLabel))]),
      e._v(" · " + e._s(e.detailLabel))
    ]),
    t("div", { staticClass: "px-4 text-caption pb-1" }, [e._v(e._s(e.advancedLabel))]),
    t(@@VROW@@, { attrs: { dense: "", align: "center" } }, [
      t(@@VCOL@@, { attrs: { cols: "6", sm: "3" } }, [
        t(@@V_TEXT_FIELD@@, {
          attrs: { label: "Dryer °C (45-65)", type: "number", dense: "", outlined: "", "hide-details": "", min: "45", max: "65", step: "1", disabled: !e.canStart },
          model: { value: e.th, callback: function (s) { e.th = s }, expression: "th" }
        })
      ]),
      t(@@VCOL@@, { attrs: { cols: "6", sm: "3" } }, [
        t(@@V_TEXT_FIELD@@, {
          attrs: { label: "Hours (1-24)", type: "number", dense: "", outlined: "", "hide-details": "", min: "1", max: "24", step: "1", disabled: !e.canStart },
          model: { value: e.hh, callback: function (s) { e.hh = s }, expression: "hh" }
        })
      ]),
      t(@@VCOL@@, { attrs: { cols: "12", sm: "6" } }, [
        t(@@V_BTN@@, { staticClass: "mr-1", attrs: { color: "primary", small: "", disabled: !e.canStart }, on: { click: e.doStart } }, [e._v("Start drying")]),
        t(@@V_BTN@@, { attrs: { color: "error", small: "", disabled: !e.canStop }, on: { click: e.doStop } }, [e._v("Stop drying")])
      ])
    ]),
    e.tempHint ? t("div", { staticClass: "px-4 text-caption" }, [e._v(e._s(e.tempHint))]) : e._e(),
    e.hotWarning ? t(@@V_ALERT@@, { staticClass: "mx-4 mt-1", attrs: { type: "warning", text: "", outlined: "", dense: "" } }, [e._v(e._s(e.hotWarning))]) : e._e(),
    e.disarmFailed ? t(@@V_ALERT@@, { staticClass: "mx-4 mt-1", attrs: { type: "error", text: "", outlined: "", dense: "" } }, [e._v("Keep-dry could not be disarmed: the NUC monitor may start the heater again. Turn keep-dry off once the monitor is reachable.")]) : e._e(),
    e.msg ? t(@@V_ALERT@@, { staticClass: "mx-4 mt-1", attrs: { type: e.bad ? "error" : "success", text: "", outlined: "", dense: "" } }, [e._v(e._s(e.msg))]) : e._e(),
    t(@@VROW@@, { attrs: { dense: "", align: "center" } }, [
      t(@@VCOL@@, { attrs: { cols: "6", sm: "4" } }, [
        t(@@V_SELECT@@, {
          attrs: { label: "Preset", items: e.presetNames, dense: "", outlined: "", "hide-details": "", clearable: "", disabled: !e.canStart },
          model: { value: e.presetName, callback: function (s) { e.applyPreset(s) }, expression: "presetName" }
        })
      ]),
      t(@@VCOL@@, { attrs: { cols: "6", sm: "8" } }, [
        t(@@V_CHECKBOX@@, {
          attrs: { label: e.rotationBlocked ? ("Rotate spools while drying (blocked: " + e.boxLoadedLabel + " loaded)") : "Rotate spools while drying", dense: "", "hide-details": "", disabled: e.rotation == null || (e.rotationBlocked && !e.rotation) },
          model: { value: e.rotation, callback: function (s) { e.onRotToggle(s) }, expression: "rotation" }
        })
      ])
    ]),
    t(@@VROW@@, { attrs: { dense: "", align: "center" } }, [
      t(@@VCOL@@, { attrs: { cols: "12" } }, [
        t(@@V_CHECKBOX@@, {
          attrs: { label: e.keepLabel, dense: "", "hide-details": "", disabled: e.keepOffline || !e.keepAvailable },
          model: { value: e.keepDry, callback: function (s) { e.onKeepToggle(s) }, expression: "keepDry" }
        })
      ]),
      t(@@VCOL@@, { attrs: { cols: "6", sm: "3" } }, [
        t(@@V_TEXT_FIELD@@, {
          attrs: { label: "Heat on at % humidity", type: "number", dense: "", outlined: "", "hide-details": "", step: "1", disabled: !e.keepAvailable },
          model: { value: e.humOn, callback: function (s) { e.humOn = s; e.levelsDirty = true }, expression: "humOn" },
          on: { change: function (s) { e.setLevel("humOn", s) } }
        })
      ]),
      t(@@VCOL@@, { attrs: { cols: "6", sm: "3" } }, [
        t(@@V_TEXT_FIELD@@, {
          attrs: { label: "Heat off at % humidity", type: "number", dense: "", outlined: "", "hide-details": "", step: "1", disabled: !e.keepAvailable },
          model: { value: e.humOff, callback: function (s) { e.humOff = s; e.levelsDirty = true }, expression: "humOff" },
          on: { change: function (s) { e.setLevel("humOff", s) } }
        })
      ])
    ])
  ]);
};
// Calls go(headers) with Fluidd's own login ({} if nobody is logged in), after Fluidd has
// renewed it if it is about to run out. Only for requests to the printer.
var qdAuth = function (store, go) {
  var read = function () {
    try {
      var t = localStorage.getItem(store.getters["config/getTokenKeys"]["user-token"]);
      return t ? { Authorization: "Bearer " + t } : {};
    } catch (err) { return {}; }
  };
  if (!read().Authorization) return go({});
  var timer;
  var renew = Promise.resolve().then(function () { return store.dispatch("auth/checkToken"); })
    .then(function (old) { return old ? store.dispatch("auth/refreshTokens") : null; })
    .catch(function () {});
  var limit = new Promise(function (done) { timer = setTimeout(done, 5000); });
  return Promise.race([renew, limit]).then(function () { clearTimeout(timer); return go(read()); });
};
var qdDryerOpts = {
  name: "QdBoxDryer",
  data: function () {
    return {
      box: null, needLogin: false, ready: false, printing: false, th: 45, hh: 1, msg: "", bad: false, busyUntil: 0,
      adv: null, presetName: null, rotation: null, presetsFromFile: false,
      keepDry: false, keepArmed: false, keepTemp: 45, keepHours: 12, humOn: 40, humOff: 15, keepMsg: "", keepOffline: false,
      keepError: "", disarmFailed: false, levelsDirty: false, keepSeq: 0, keepPolling: false, dataAt: 0, polling: false, pollSeq: 0, pollPromise: null,
      presets: [["PLA", 55, 12], ["PETG", 60, 12], ["ABS", 60, 12], ["ASA", 60, 12],
        ["TPU", 60, 12], ["PA", 60, 12], ["PC", 60, 12]],
      // Highest drying temperature: by filament id, and by type as a fallback.
      // Built-in copy of the firmware's filament list, replaced by loadLimits().
      idLimits: {},
      typeLimits: { "PLA": 45, "PLA-CF": 45, "PAHT-S": 45, "ABS": 65, "ABS-GF": 65, "ASA": 65,
        "PA": 65, "PA-CF": 65, "PA-GF": 65, "PA6-CF": 65, "PA12-CF": 65, "PAHT-CF": 65, "PAHT-GF": 65,
        "PC": 65, "PEBA": 65, "PET-CF": 65, "PET-GF": 65, "PETG": 65, "PETG-CF": 65, "PETG-GF": 65,
        "PPS-CF": 65, "PPS-GF": 65, "TPU": 65 }
    };
  },
  computed: {
    // Base URL of the printer selected in Fluidd ("" = the one serving the page).
    apiBase: function () {
      var c = this.$store && this.$store.state && this.$store.state.config;
      return (c && c.apiUrl) || "";
    },
    // The NUC monitor only controls the printer that serves this page.
    keepAvailable: function () {
      if (!this.apiBase) return true;
      try {
        return new URL(this.apiBase, window.location.href).hostname === window.location.hostname;
      } catch (err) { return false; }
    },
    // Temperature the spools are, or are about to be, exposed to.
    dryTemp: function () {
      var b = this.box, t = Number(this.th) || 0;
      if (b && Number(b.dry) === 1 && Number(b.target) > 0) t = Number(b.target);
      return this.keepDry && this.keepArmed ? Math.max(t, Number(this.keepTemp) || 0) : t;
    },
    keepLabel: function () {
      if (!this.keepAvailable) return "Keep dry (not available for this printer)";
      if (this.keepOffline) return "Keep dry (NUC monitor offline)";
      if (!this.keepDry) return "Keep dry (heats when the box gets humid)";
      return "Keep dry: " + this.keepTemp + " °C, heat on at " + this.humOn + " %, off at " + this.humOff +
        " % (" + (this.keepArmed ? "on" : "stopped") + ")";
    },
    // Which filaments suit that temperature (works without any spool detected).
    tempHint: function () {
      var t = this.dryTemp, lim = this.typeLimits, hot = [], fine = [];
      if (!t) return "";
      Object.keys(lim).forEach(function (k) {
        if (lim[k] < t) { hot.push(k === "PAHT-S" ? "PAHT support" : k); return; }
        var f = k.split("-")[0].replace(/^(Ultra)?PA(\d+|HT)?$/i, "PA");
        if (fine.indexOf(f) < 0) fine.push(f);
      });
      return "At " + t + " °C: " + (hot.length ? "remove " + hot.join(", ") + " · " : "") +
        "fine for " + (fine.join(", ") || "none");
    },
    hotWarning: function () {
      var e = this, t = e.dryTemp, hot = [], unknown = [], min = t;
      ((e.adv && e.adv.spools) || []).forEach(function (x) {
        var lim = e.spoolLimit(x), name = x.label + " " + (x.name || x.material || "?");
        if (lim == null) { if (t > 45) unknown.push(name); return; }
        if (lim < t) { hot.push(name + " (max " + lim + " °C)"); min = Math.min(min, lim); }
      });
      var parts = [];
      if (hot.length) {
        parts.push(t + " °C is too hot for " + hot.join(", ") + ". Remove " +
          (hot.length > 1 ? "them" : "it") + " or set " + min + " °C.");
      }
      if (unknown.length) parts.push("Check " + unknown.join(", ") + ": drying limit unknown.");
      return parts.join(" ");
    },
    presetNames: function () {
      return this.presets.map(function (p) { return p[0]; });
    },
    stateLabel: function () {
      if (this.needLogin) return "log in to Fluidd first";
      if (!this.box) return "no box";
      var d = Number(this.box.dry);
      return d === 1 ? "drying" : d === 0 ? "idle" : "state " + d;
    },
    boxLoadedLabel: function () {
      var a = this.adv;
      if (!a) return "unknown";
      if (a.loaded_box_slot != null) return a.loaded_label || "1";
      if (a.occupied && a.occupied.length) return a.occupied.join(", ");
      if (a.extruder_loaded) return "extruder";
      if (a.presence_unknown) return "unknown slot";
      return null;
    },
    rotationBlocked: function () {
      if (!this.adv) return true;
      return this.boxLoadedLabel != null || !!this.adv.presence_unknown;
    },
    advancedLabel: function () {
      var a = this.adv;
      if (!a) return "Auto-reload: — (status unknown)";
      var parts = ["Auto-reload " + (a.auto_reload ? "on" : "off")];
      if (this.keepError) parts.push(this.keepError);
      if (this.keepDry) {
        if (this.keepOffline) parts.push("keep-dry monitor offline (last known: " + (this.keepArmed ? "armed" : "not armed") + ")");
        else parts.push("keep-dry " + (this.keepArmed ? ("armed " + this.keepTemp + "\u00b0 (NUC)") : "on (NUC)"));
        if (this.keepMsg && /paused|heating|starting|your/.test(this.keepMsg)) parts.push(this.keepMsg);
      } else if (/^disarmed: /.test(this.keepMsg)) {
        parts.push(this.keepMsg.replace("disarmed", "keep-dry stopped"));
      }
      if (this.rotationBlocked && this.rotation) {
        parts.push("ROTATION ON while " + this.boxLoadedLabel + " loaded — turn it off");
      }
      if (a.loaded_box_slot != null) {
        parts.push("slot " + a.loaded_label + " spare: " + (a.spares.length ? a.spares.join(", ") : "none"));
      } else if (a.occupied && a.occupied.length) {
        parts.push("filament in " + a.occupied.join(", "));
      } else if (a.pairs && a.pairs.length) {
        parts.push("no box slot loaded · matching spools: " + a.pairs.join(", "));
      } else {
        parts.push("no box slot loaded");
      }
      if (a.low.length) parts.push("low: " + a.low.join(", "));
      if (a.task_step || a.task_paused) {
        parts.push("task " + (a.task_step || "?") + (a.task_paused ? " (paused)" : ""));
      }
      return parts.join(" · ");
    },
    detailLabel: function () {
      if (!this.box) return "—";
      var parts = [];
      if (this.box.temp != null) parts.push(Number(this.box.temp).toFixed(1) + " °C");
      if (this.box.hum != null) parts.push(Math.round(this.box.hum) + " %RH");
      if (Number(this.box.dry) === 1 && this.box.left != null) parts.push(Math.round(this.box.left) + " min left");
      if (!this.box.online) parts.push("offline");
      return parts.join(" · ") || "—";
    },
    canStart: function () {
      var a = this.adv;
      return !!(this.box && this.box.online && this.ready && !this.printing &&
        Number(this.box.dry) === 0 && Date.now() >= this.busyUntil &&
        this.dataAt && (Date.now() - this.dataAt) < 6000 &&
        a && !a.task_step && !a.task_paused &&
        this.rotation != null && !(this.rotation && this.rotationBlocked));
    },
    canStop: function () {
      return !!(this.box && this.box.online && this.ready &&
        Number(this.box.dry) !== 0 && Date.now() >= this.busyUntil);
    }
  },
  methods: {
    // fetch + body parsing with a time limit (a powered-off host never answers).
    timedFetch: function (url, opts, parse) {
      var ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 5000) : null;
      var o = Object.assign({ cache: "no-store" }, opts);
      if (ctrl) o.signal = ctrl.signal;
      return fetch(url, o).then(parse).finally(function () { if (timer) clearTimeout(timer); });
    },
    // A request to the printer, with the Fluidd login.
    printerFetch: function (path, opts) {
      var e = this;
      return qdAuth(e.$store, function (h) {
        return fetch(e.apiBase + path, Object.assign({ cache: "no-store", headers: h }, opts));
      });
    },
    // Keep-dry lives in the NUC monitor add-on (always-on); sync its state.
    // Own in-flight guard and sequence: it must not depend on the printer poll.
    refreshKeep: function () {
      var e = this;
      if (!e.keepAvailable) {
        e.keepDry = false; e.keepArmed = false; e.keepMsg = ""; e.keepError = "";
        return;
      }
      if (e.keepPolling) return;
      e.keepPolling = true;
      var seq = ++e.keepSeq;
      e.timedFetch(QD_KEEP_API + "/api/keepdry", {}, function (r) { return r.json(); })
        .then(function (k) {
          if (seq !== e.keepSeq) return; // changed by keepPost meanwhile
          if (!k || typeof k !== "object") return;
          e.keepDry = !!k.enabled; e.keepArmed = !!k.armed;
          if (k.temp) e.keepTemp = parseInt(k.temp, 10);
          if (k.hours) e.keepHours = parseInt(k.hours, 10);
          e.takeLevels(k);
          e.keepMsg = k.last_msg || "";
          e.keepOffline = false;
          if (k.armed === false) e.disarmFailed = false;
          if (!/failed/.test(e.keepMsg)) e.keepError = "";
        })
        .catch(function () { if (seq === e.keepSeq) e.keepOffline = true; })
        .then(function () { e.keepPolling = false; });
    },
    // Resolves to true only if fresh printer status was received.
    refresh: function (force) {
      var e = this;
      if (e.polling) {
        if (force) {
          return (e.pollPromise || Promise.resolve()).then(function () { return e.refresh(true); });
        }
        return e.pollPromise || Promise.resolve();
      }
      e.polling = true;
      var seq = ++e.pollSeq;
      var p = qdAuth(e.$store, function (h) { return e.timedFetch(e.apiBase + "/printer/objects/query?box_extras=&multi_color_controller=&print_stats=&webhooks=&save_variables=&filament_switch_sensor%20filament_switch_sensor=", { headers: h }, function (r) {
          if (r.status === 401) { e.needLogin = true; throw new Error("login needed"); }
          if (e.needLogin) { e.needLogin = false; e.loadPresets(); e.loadLimits(); }
          return r.json();
        }); })
        .then(function (j) {
          if (seq !== e.pollSeq) return false;
          var s = (j.result && j.result.status) || {};
          var bx = s.box_extras || {};
          var b = (bx.boxes || [])[0];
          if (b) {
            e.box = { online: !!b.is_online, temp: b.aht20_temp, hum: b.aht20_humidity, dry: b.dry_state, left: b.end_time, target: b.box_target_temp };
          } else {
            var m = ((s.multi_color_controller || {}).box) || {};
            e.box = m.box0_aht20_temp !== undefined ? {
              online: !!m.box0_is_online, temp: m.box0_aht20_temp, hum: m.box0_aht20_humidity,
              dry: m.box0_dry_state, left: m.box0_end_time
            } : null;
          }
          // phase 5 read-only summary: auto-reload state, loaded box slot,
          // same material/colour/vendor spares, low spools.
          try {
            var mcc = s.multi_color_controller || {};
            var vars = s.save_variables || {};
            if (vars.variables) vars = vars.variables;
            var fis = (b && b.filament_info) || [];
            var slots = [];
            var loadedPre = String(bx.loaded_slot || (mcc.box || {}).loaded_slot || "");
            var presenceUnknown = !b;
            for (var i = 0; i < fis.length && i < 4; i++) {
              var fi = fis[i] || {};
              var ins = b["box_inserted_" + i];
              var present = (ins === undefined) ? true : (Number(ins) === 1 || loadedPre === "slot" + i);
              slots.push({
                label: "1" + String.fromCharCode(65 + i),
                id: fi.filament_id || "",
                material: String(fi.filament_type || "").toUpperCase(),
                name: fi.filament_str || "",
                vendor: String(fi.vendor_str || "").toUpperCase(),
                color: String((fi.color_rgb_str || [])[0] || "").toUpperCase(),
                per: fi.filament_per,
                present: present
              });
            }
            // Presence must be read from box_inserted_0..3 even when
            // filament_info is empty (fail-closed safety for rotation).
            var occupied = [];
            if (b) {
              for (var oi = 0; oi < 4; oi++) {
                var oins = b["box_inserted_" + oi];
                if (oins === undefined) { presenceUnknown = true; continue; }
                if (Number(oins) === 1 || loadedPre === "slot" + oi) {
                  occupied.push("1" + String.fromCharCode(65 + oi));
                }
              }
            }
            var loadedRaw = bx.loaded_slot || (mcc.box || {}).loaded_slot;
            var m = /^slot(\d+)$/.exec(String(loadedRaw || ""));
            var li = m ? parseInt(m[1], 10) : null;
            if (li != null && (li < 0 || li >= 4)) li = null;
            var low = [];
            slots.forEach(function (x) {
              if (x.present && x.per != null && Number(x.per) <= 10) low.push(x.label + " " + Math.round(Number(x.per)) + "%");
            });
            var pairs = [];
            for (var p1 = 0; p1 < slots.length; p1++) {
              for (var p2 = p1 + 1; p2 < slots.length; p2++) {
                var A = slots[p1], B = slots[p2];
                if (A.present && B.present && A.material && A.material === B.material && A.color && A.color === B.color && A.vendor && A.vendor === B.vendor) {
                  pairs.push(A.label + "\u2194" + B.label);
                }
              }
            }
            var spares = [];
            var loadedLabel = "";
            if (li != null && slots[li]) {
              loadedLabel = slots[li].label;
              var src = slots[li];
              slots.forEach(function (x, idx) {
                if (idx === li || !x.present) return;
                if (src.material && src.material === x.material && src.color && src.color === x.color && src.vendor && src.vendor === x.vendor) {
                  spares.push(x.label);
                }
              });
            }
            var runout = s["filament_switch_sensor filament_switch_sensor"];
            if (!runout) presenceUnknown = true;
            var rollRaw = vars.box_drying_roll_enable;
            e.adv = {
              auto_reload: !!vars.auto_reload_detect,
              roll: rollRaw == null ? null : !!Number(rollRaw),
              loaded_box_slot: li,
              loaded_label: loadedLabel,
              occupied: occupied,
              spools: slots.filter(function (x) { return x.present; }),
              presence_unknown: presenceUnknown,
              extruder_loaded: !!(runout && runout.filament_detected),
              spares: spares,
              pairs: pairs,
              low: low,
              task_step: (mcc.task || {}).current_step || "",
              task_paused: !!(mcc.task || {}).is_paused
            };
          } catch (err) { /* keep previous adv */ }
          if (e.adv && e.adv.roll != null) e.rotation = e.adv.roll;
          e.ready = ((s.webhooks || {}).state || "") === "ready";
          var ps = ((s.print_stats || {}).state || "").toLowerCase();
          e.printing = ps === "printing" || ps === "paused";
          e.dataAt = Date.now();
          e.refreshKeep();
          return true;
        })
        .catch(function () { return false; /* keep previous values while offline */ })
        .then(function (fresh) {
          e.polling = false;
          return fresh;
        });
      e.pollPromise = p;
      return p;
    },
    sendP: function (cmd, okMsg) {
      var e = this;
      e.busyUntil = Date.now() + 3500;
      return e.printerFetch("/printer/gcode/script?script=" + encodeURIComponent(cmd), { method: "POST" })
        .then(function (r) {
          if (r.status === 401) { e.msg = "Not sent: log in to Fluidd first"; e.bad = true; return false; }
          return r.text().then(function (t) {
            if (r.ok) { e.msg = okMsg; e.bad = false; return true; }
            var m = t;
            try { var j = JSON.parse(t); m = (j.error && j.error.message) || t; } catch (err) { /* keep text */ }
            e.msg = m; e.bad = true;
            return false;
          });
        })
        .catch(function (err) { e.msg = "Request failed: " + err; e.bad = true; return false; })
        .then(function (ok) {
          setTimeout(function () { e.refresh(); }, 900);
          return ok;
        });
    },
    send: function (cmd, okMsg) {
      this.sendP(cmd, okMsg);
    },
    startBlock: function (t, h) {
      if (!(Number.isInteger(t) && t >= 45 && t <= 65)) return "Target must be 45-65 °C (QIDI dryer range)";
      if (!(Number.isInteger(h) && h >= 1 && h <= 24)) return "Hours must be 1-24 (whole hours)";
      if (!this.box || !this.box.online) return "Box offline";
      if (!this.ready || this.printing) return "Printer not ready";
      if (Number(this.box.dry) !== 0) return "Box is already drying";
      if (this.rotation == null) return "Spool rotation state unknown — cannot start";
      if (this.rotation && this.rotationBlocked) {
        return "Cannot start drying: spool rotation is on while filament " + this.boxLoadedLabel + " is loaded — turn rotation off first";
      }
      if (!this.adv) return "Box status unknown — cannot start";
      if (this.adv.task_step || this.adv.task_paused) return "Box task active — wait for it to finish";
      if (!this.dataAt || (Date.now() - this.dataAt) > 6000) return "Status stale — retry";
      return null;
    },
    doStart: function () {
      var t = Number(this.th), h = Number(this.hh), e = this;
      var why = e.startBlock(t, h);
      if (why) { e.msg = why; e.bad = true; return; }
      var hot = e.hotWarning;
      if (!window.confirm(hot ? "WARNING: " + hot + "\n\nStart drying anyway at " + t + " °C for " + h + " h?"
        : "Start drying box 1 at " + t + " °C for " + h + " h?")) return;
      // Re-query after the dialog and re-run every guard before sending.
      e.refresh(true).then(function (fresh) {
        if (!fresh) { e.msg = "Could not re-check the printer status — not started, retry"; e.bad = true; return; }
        var why2 = e.startBlock(t, h);
        if (why2) { e.msg = why2; e.bad = true; return; }
        if (e.hotWarning && e.hotWarning !== hot) { e.msg = "Not started. " + e.hotWarning; e.bad = true; return; }
        e.sendP("BOX_START_DRYING BOX=1 TIME=" + h + " TEMP=" + t, "Drying started").then(function (ok) {
          if (ok && e.keepDry && e.keepAvailable) {
            e.keepTemp = t; e.keepHours = h;
            e.keepPost({ enabled: true, armed: true, temp: t, hours: h });
          }
        });
      });
    },
    doStop: function () {
      if (!window.confirm("Stop drying box 1?")) return;
      // Always attempt to disarm keep-dry, even if local state looks off.
      var e = this;
      if (e.keepAvailable) {
        e.keepDry = false; e.keepArmed = false;
        Promise.resolve(e.keepPost({ enabled: false }, true)).then(function (ok) {
          e.disarmFailed = ok === false;
        });
      }
      e.sendP("BOX_STOP_DRYING BOX=1", "Drying stopped");
    },
    // Limit in °C, or null if the filament is not known.
    spoolLimit: function (x) {
      var lim = this.idLimits[x.id];
      if (lim == null) lim = this.typeLimits[x.material];
      return lim == null ? null : lim;
    },
    // The firmware's filament list has a drying temperature for every filament.
    loadLimits: function () {
      var e = this;
      e.printerFetch("/server/files/config/.qidi_filaments/filament-0.4.json")
        .then(function (r) { return r.ok ? r.json() : Promise.reject("HTTP " + r.status); })
        .then(function (db) {
          var ids = {}, types = {};
          Object.keys(db).forEach(function (k) {
            var f = db[k] || {}, lim = Number((f.filament_dev_ams_drying_temperature || [])[0]);
            if (!(lim > 0)) return;
            if (f.filament_id) ids[f.filament_id] = lim;
            var ty = String(f.type || "").toUpperCase();
            if (ty) types[ty] = Math.min(lim, types[ty] || lim);
          });
          if (!Object.keys(types).length) return;
          e.idLimits = ids;
          e.typeLimits = Object.assign({}, e.typeLimits, types);
        })
        .catch(function () { /* keep the built-in limits */ });
    },
    applyPreset: function (name) {
      this.presetName = name;
      if (!name) return;
      var found = this.presets.filter(function (p) { return p[0] === name; })[0];
      if (!found) return;
      var lim = this.typeLimits[String(found[0]).toUpperCase()];
      this.th = lim ? Math.min(found[1], lim) : found[1];
      this.hh = found[2];
      this.msg = "Preset " + found[0] + ": " + this.th + " °C, " + found[2] + " h";
      this.bad = false;
      if (this.keepDry && this.keepTemp !== this.th &&
          window.confirm("Also use " + this.th + " °C (" + found[0] + ") for Keep dry?")) {
        this.keepTemp = this.th;
        this.keepPost({ temp: this.th, hours: this.hh });
      }
    },
    loadPresets: function () {
      var e = this;
      e.printerFetch("/server/files/config/drying.conf")
        .then(function (r) { return r.ok ? r.text() : Promise.reject("HTTP " + r.status); })
        .then(function (txt) {
          var out = [], seen = {};
          String(txt || "").split(/\r?\n/).forEach(function (line) {
            var s = line.trim();
            if (!s || s.charAt(0) === ";" || s.charAt(0) === "#") return;
            var c = s.split(/\s+/);
            if (c.length < 4) return;
            var name = c[0], temp = parseInt(c[2], 10), mins = parseInt(c[3], 10);
            if (!name || seen[name.toLowerCase()]) return;
            if (!(temp >= 45 && temp <= 65) || !(mins > 0)) return;
            var hours = Math.min(24, Math.max(1, Math.round(mins / 60)));
            seen[name.toLowerCase()] = true;
            out.push([name, temp, hours]);
          });
          if (out.length) {
            e.presets = out;
            e.presetsFromFile = true;
          }
        })
        .catch(function () { /* keep built-in fallback presets */ });
    },
    // Resolves to true if the monitor accepted the change.
    keepPost: function (body, quiet) {
      var e = this;
      e.keepSeq++; // a poll already on its way must not overwrite this change
      return e.timedFetch(QD_KEEP_API + "/api/keepdry", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }, function (r) {
        return r.json().then(function (j) {
          if (!r.ok || !j.ok) throw new Error((j && j.error) || ("HTTP " + r.status));
          var k = j.keepdry || {};
          e.keepDry = !!k.enabled; e.keepArmed = !!k.armed;
          if (k.temp) e.keepTemp = parseInt(k.temp, 10);
          if (k.hours) e.keepHours = parseInt(k.hours, 10);
          e.takeLevels(k);
          e.keepMsg = k.last_msg || "";
          e.keepOffline = false;
          e.keepError = "";
          e.disarmFailed = false;
          return true;
        });
      }).catch(function (err) {
        e.keepOffline = true;
        e.keepError = "keep-dry NUC error: " + (err && err.message ? err.message : err);
        if (!quiet) { e.msg = e.keepError; e.bad = true; }
        return false;
      });
    },
    onKeepToggle: function (val) {
      var want = !!val;
      if (!want) {
        this.keepDry = false; this.keepArmed = false;
        this.keepPost({ enabled: false });
        this.msg = "Keep dry disabled (NUC monitor)"; this.bad = false;
        return;
      }
      var drying = this.box && Number(this.box.dry) === 1, self = this;
      var t = drying ? Math.round(Number(this.box.target)) : Number(this.th), h = Number(this.hh);
      var on = Number(this.humOn), off = Number(this.humOff);
      var why = !(Number.isInteger(t) && t >= 45 && t <= 65) ? "Target must be 45-65 °C (QIDI dryer range)"
        : !(Number.isInteger(h) && h >= 1 && h <= 24) ? "Hours must be 1-24 (whole hours)" : this.levelError(on, off);
      var hot = this.hotWarning;
      if (why || !window.confirm((hot ? "WARNING: " + hot + "\n\n" : "") + "Keep dry at " + t + " °C? The heater switches on by itself at " +
          on + " % humidity and off at " + off + " % (at most " + h + " h per run), until you untick Keep dry or press Stop.")) {
        this.keepDry = true; // put the checkbox back
        this.$nextTick(function () { self.keepDry = false; });
        if (why) { this.msg = why; this.bad = true; }
        return;
      }
      this.keepDry = true; this.keepTemp = t; this.keepHours = h;
      this.msg = "Keep dry on: " + t + " °C"; this.bad = false;
      this.keepPost({ enabled: true, armed: true, temp: t, hours: h, hum_on: on, hum_off: off });
    },
    levelError: function (on, off) {
      return Number.isInteger(on) && Number.isInteger(off) && on >= 20 && on <= 80 && off >= 5 && off <= on - 10
        ? null : "Humidity: heat on at 20-80 %, off at 5 % or more and at least 10 below that";
    },
    setLevel: function (key, val) {
      this[key] = Number(val);
      this.levelsDirty = true;
      var why = this.levelError(this.humOn, this.humOff);
      if (why) { this.msg = why; this.bad = true; return; }
      if (this.keepDry) this.keepPost({ hum_on: this.humOn, hum_off: this.humOff });
    },
    // Levels from the monitor, unless the user is changing them here.
    takeLevels: function (k) {
      if (this.levelsDirty && (k.hum_on !== Number(this.humOn) || k.hum_off !== Number(this.humOff))) return;
      this.levelsDirty = false;
      if (k.hum_on) this.humOn = k.hum_on;
      if (k.hum_off) this.humOff = k.hum_off;
    },
    onRotToggle: function (val) {
      if (val && (this.rotationBlocked || this.rotation == null)) {
        // force the v-checkbox back to unchecked even though the model was already false
        var self = this;
        this.rotation = true;
        this.$nextTick(function () { self.rotation = false; });
        this.msg = "Spool rotation blocked: filament is loaded in " + this.boxLoadedLabel + " — remove it first";
        this.bad = true;
        return;
      }
      this.rotation = !!val;
      this.busyUntil = Date.now() + 3500;
      this.send("SAVE_VARIABLE VARIABLE=box_drying_roll_enable VALUE=" + (val ? "1" : "0"),
        "Spool rotation " + (val ? "enabled" : "disabled"));
    }
  },
  mounted: function () {
    try {
      localStorage.removeItem("qbc_keep_dry"); localStorage.removeItem("qbc_keep_armed");
      localStorage.removeItem("qbc_keep_t"); localStorage.removeItem("qbc_keep_h");
    } catch (err) {}
    this.refresh();
    this.loadPresets();
    this.loadLimits();
    this.qdTimer = setInterval(this.refresh, 2000);
  },
  beforeDestroy: function () {
    clearInterval(this.qdTimer);
  }
};
var qdBoxDryerCard = @@NORM@@(qdDryerOpts, qdDryerRender, [], !1, null, null).exports;
