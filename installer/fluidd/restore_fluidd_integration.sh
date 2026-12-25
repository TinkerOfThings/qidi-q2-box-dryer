#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Undo apply_fluidd_integration.sh: restore Fluidd to factory and drop the page.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
FLUIDD="${FLUIDD_DIR:-/home/qidi/fluidd}"
[ -f "$FLUIDD/index.html" ] || FLUIDD=/home/mks/fluidd
export FLUIDD
export FLUIDD_DIR="$FLUIDD"

rc=0
python3 "$SRC/patch_fluidd_box.py" --restore || rc=$?

python3 - "$FLUIDD" "$SRC" <<'PY'
import os, sys
fdir = sys.argv[1]
sys.path.insert(0, sys.argv[2])
import patch_fluidd_box as base
base.remove_widget(fdir)
# strip auto-update helpers: prefer the pristine factory copy (byte-identical).
# IMPORTANT: only touch index.html when it actually carries our markers. An
# unmarked index.html may be a NEW factory page installed by a Qidi firmware
# update; blindly replacing it with an old .factory.bak would downgrade it to
# the previous bundle (or fail if that bundle was removed).
ip = os.path.join(fdir, "index.html")
fbak = ip + ".factory.bak"
start, end = "<!--qidi-sw-autoupdate-->", "<!--/qidi-sw-autoupdate-->"
cur_html = open(ip, encoding="utf-8", newline="").read()
if (start not in cur_html) and ("qidi_box_widget" not in cur_html):
    print("[INFO] index.html is factory (unmarked); left untouched")
else:
    restored = False
    if os.path.exists(fbak):
        fh = open(fbak, encoding="utf-8", newline="").read()
        import re as _re
        mm = _re.search(r'src="(?:\./|/)?(assets/index-[\w-]+\.js)"', fh)
        curm = _re.search(r'src="(?:\./|/)?(assets/index-[\w-]+\.js)"', cur_html)
        if mm and curm and mm.group(1) == curm.group(1) and os.path.isfile(os.path.join(fdir, mm.group(1))):
            os.replace(fbak, ip)
            print("[OK] index.html restored from factory backup")
            restored = True
        else:
            print("[WARN] index.html.factory.bak does not match the active bundle; stripping markers instead")
    if not restored:
        html = cur_html
        if start in html and end in html:
            a = html.index(start); b = html.index(end, a) + len(end)
            html = html[:a] + html[b:]
        if "qidi_box_widget.js" in html:
            html = "".join(l for l in html.splitlines(True) if "qidi_box_widget.js" not in l)
        open(ip, "w", encoding="utf-8", newline="").write(html)
        print("[OK] index.html integration markers removed")
PY
python3 - "$FLUIDD" <<'PY'
import os, re, sys
fdir = sys.argv[1]
problems = []
ip = os.path.join(fdir, "index.html")
html = open(ip, encoding="utf-8", newline="").read()
if "qidi-sw-autoupdate" in html or "qidi_box_widget" in html:
    problems.append("index.html still has integration markers")
m = re.search(r'src="(?:\./|/)?(assets/index-[\w-]+\.js)"', html)
if not m or not os.path.isfile(os.path.join(fdir, m.group(1))):
    problems.append("index.html references a missing bundle")
bundle = m.group(1) if m else None
if bundle:
    js = open(os.path.join(fdir, bundle), encoding="utf-8", newline="").read()
    if any(x in js for x in ("qdv2-", "_qFilaCat", "qd-box-fix-")):
        problems.append("bundle still patched")
swp = os.path.join(fdir, "sw.js")
if os.path.isfile(swp):
    sw = open(swp, encoding="utf-8", newline="").read()
    if "qidi_sw_autoupdate" in sw or "qdv2-" in sw:
        problems.append("sw.js still patched")
if problems:
    print("[ERROR] restore incomplete: " + "; ".join(problems))
    sys.exit(1)
PY
vrc=$?
if [ "$rc" -ne 0 ] || [ "$vrc" -ne 0 ]; then
  echo "[ERROR] Fluidd restore did not complete cleanly (patch rc=$rc, verify rc=$vrc)" >&2
  exit 1
fi
echo "[OK] Fluidd integration removed. Hard-refresh Fluidd (Ctrl+F5)."
