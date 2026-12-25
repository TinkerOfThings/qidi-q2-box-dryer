"""End-to-end deploy/restore script tests in a throw-away Fluidd tree.

Uses the factory bundle/sw fixtures from $QIDI_FLUIDD_FIXTURES when set; skips otherwise.
Covers: fresh apply -> restore, restore idempotence, re-apply after a simulated
QIDI firmware update (new bundle name + unmarked index.html), restore on an
unmarked new index (must not clobber it with a stale factory backup), truncated
bundle recovery, and rollback when a factory bundle does not fit.
"""
from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APPLY = os.path.join(ROOT, "installer", "fluidd", "apply_fluidd_integration.sh")
RESTORE = os.path.join(ROOT, "installer", "fluidd", "restore_fluidd_integration.sh")
FB = os.path.join(os.environ.get("QIDI_FLUIDD_FIXTURES", ""), "index-nyEzQB9T.js")
SWB = os.path.join(os.environ.get("QIDI_FLUIDD_FIXTURES", ""), "sw.js")
pytestmark = pytest.mark.skipif(
    not (os.path.isfile(FB) and os.path.isfile(SWB)),
    reason="factory Fluidd fixtures not present",
)


def md5(p):
    return hashlib.md5(open(p, "rb").read()).hexdigest()


def make_fluidd(d, bundle="index-nyEzQB9T.js"):
    os.makedirs(os.path.join(d, "assets"), exist_ok=True)
    shutil.copyfile(FB, os.path.join(d, "assets", bundle))
    html = ('<!doctype html><html><head><script type="module" crossorigin '
            'src="./assets/%s"></script></head><body><div id="app"></div></body></html>\n' % bundle)
    with open(os.path.join(d, "index.html"), "w") as f:
        f.write(html)
    sw = open(SWB, encoding="utf-8", errors="surrogateescape").read()
    sw2 = sw.replace("assets/index-nyEzQB9T.js", "assets/" + bundle)
    assert sw2 != sw or bundle == "index-nyEzQB9T.js"
    with open(os.path.join(d, "sw.js"), "w", encoding="utf-8", errors="surrogateescape") as f:
        f.write(sw2)
    return html


def run(script, d):
    return subprocess.run(["bash", script], env=dict(os.environ, FLUIDD_DIR=d),
                          capture_output=True, text=True, timeout=180)


def read(p, **kw):
    return open(p, encoding=kw.pop("encoding", "utf-8"), errors=kw.pop("errors", "strict"), **kw).read()


def bundle_rev(path):
    return "qdv2-6-qidibox-" + hashlib.sha256(open(path, "rb").read()).hexdigest()[:10]


def test_fresh_apply_and_restore_roundtrip(tmp_path):
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    orig_html = make_fluidd(d)
    orig_bundle = md5(os.path.join(d, "assets/index-nyEzQB9T.js"))
    r = run(APPLY, d)
    assert r.returncode == 0, r.stdout + r.stderr
    rev = bundle_rev(os.path.join(d, "assets/index-nyEzQB9T.js"))
    assert '"revision":"%s"' % rev in read(os.path.join(d, "sw.js"), errors="surrogateescape")
    assert "index-nyEzQB9T.js" in read(os.path.join(d, "sw.js"), errors="surrogateescape")
    assert "qidi-sw-autoupdate" in read(os.path.join(d, "index.html"))
    assert os.path.exists(os.path.join(d, "index.html.factory.bak"))
    assert md5(os.path.join(d, "assets/index-nyEzQB9T.js.bak")) == orig_bundle
    for p in ("assets/index-nyEzQB9T.js", "sw.js", "index.html"):
        assert os.stat(os.path.join(d, p)).st_mode & 0o444 == 0o444, p
    for _ in range(2):  # restore is idempotent
        r = run(RESTORE, d)
        assert r.returncode == 0, r.stdout + r.stderr
        assert md5(os.path.join(d, "assets/index-nyEzQB9T.js")) == orig_bundle
        assert read(os.path.join(d, "index.html")) == orig_html
        assert "qdv2-" not in read(os.path.join(d, "sw.js"), errors="surrogateescape")
        assert "qidi_sw_autoupdate" not in read(os.path.join(d, "sw.js"), errors="surrogateescape")


def test_reapply_after_firmware_update(tmp_path):
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    make_fluidd(d)
    assert run(APPLY, d).returncode == 0
    new_html = make_fluidd(d, bundle="index-NEW99.js")  # simulated new firmware
    os.remove(os.path.join(d, "assets/index-nyEzQB9T.js"))
    r = run(APPLY, d)
    assert r.returncode == 0, r.stdout + r.stderr
    sw = read(os.path.join(d, "sw.js"), errors="surrogateescape")
    rev = bundle_rev(os.path.join(d, "assets/index-NEW99.js"))
    assert '"revision":"%s"' % rev in sw and "assets/index-NEW99.js" in sw
    idx = read(os.path.join(d, "index.html"))
    assert "index-NEW99.js" in idx and "qidi-sw-autoupdate" in idx
    assert read(os.path.join(d, "index.html.factory.bak")) == new_html
    new_orig = md5(os.path.join(d, "assets/index-NEW99.js.bak"))
    r = run(RESTORE, d)
    assert r.returncode == 0, r.stdout + r.stderr
    assert read(os.path.join(d, "index.html")) == new_html
    assert md5(os.path.join(d, "assets/index-NEW99.js")) == new_orig


def test_restore_does_not_clobber_unmarked_new_index(tmp_path):
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    make_fluidd(d)
    assert run(APPLY, d).returncode == 0
    new_html = make_fluidd(d, bundle="index-UPD2.js")  # leaves stale .factory.bak
    r = run(RESTORE, d)
    assert r.returncode == 0, r.stdout + r.stderr
    assert read(os.path.join(d, "index.html")) == new_html
    assert "qidi-sw-autoupdate" not in read(os.path.join(d, "index.html"))


def test_restore_recovers_truncated_bundle(tmp_path):
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    orig_html = make_fluidd(d)
    orig_bundle = md5(os.path.join(d, "assets/index-nyEzQB9T.js"))
    assert run(APPLY, d).returncode == 0
    bp = os.path.join(d, "assets/index-nyEzQB9T.js")
    with open(bp, "wb") as f:
        f.write(b"/*truncated*/")
    r = run(RESTORE, d)
    assert r.returncode == 0, r.stdout + r.stderr
    assert md5(bp) == orig_bundle
    assert read(os.path.join(d, "index.html")) == orig_html


def test_incompatible_bundle_fails_without_writing(tmp_path):
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    make_fluidd(d)
    bp = os.path.join(d, "assets/index-nyEzQB9T.js")
    s = read(bp, errors="surrogateescape")
    s2 = s.replace("box_extras", "box_extrasX")
    assert s2 != s
    with open(bp, "w", encoding="utf-8", errors="surrogateescape") as f:
        f.write(s2)
    before = {p: md5(os.path.join(d, p)) for p in ("assets/index-nyEzQB9T.js", "sw.js", "index.html")}
    r = run(APPLY, d)
    assert r.returncode != 0
    after = {p: md5(os.path.join(d, p)) for p in ("assets/index-nyEzQB9T.js", "sw.js", "index.html")}
    assert after == before


INDEX_REV = re.compile(r'"revision":"([^"]*)","url":"index.html"')


def test_index_precache_revision_follows_patched_page(tmp_path):
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    make_fluidd(d)
    swp = os.path.join(d, "sw.js")
    factory_rev = INDEX_REV.search(read(swp, errors="surrogateescape")).group(1)
    r = run(APPLY, d)
    assert r.returncode == 0, r.stdout + r.stderr
    rev = INDEX_REV.search(read(swp, errors="surrogateescape")).group(1)
    page = hashlib.sha256(open(os.path.join(d, "index.html"), "rb").read()).hexdigest()
    assert rev != factory_rev and rev.endswith(page[:10])
    # the reload helper must key on the bundle revision (changes on each deploy),
    # not on whichever revision happens to be listed first
    html = read(os.path.join(d, "index.html"))
    js_re = re.search(r"var m=/(.+?)/\.exec\(t\)", html).group(1)
    assert re.search(js_re, read(swp, errors="surrogateescape")).group(1) == \
        bundle_rev(os.path.join(d, "assets/index-nyEzQB9T.js"))


def test_restore_with_unrecognised_sw_entry(tmp_path):
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    make_fluidd(d)
    swp = os.path.join(d, "sw.js")
    sw = read(swp, errors="surrogateescape").replace(
        '"url":"assets/index-nyEzQB9T.js"}', '"url":"assets/index-nyEzQB9T.js","integrity":"x"}')
    with open(swp, "w", encoding="utf-8", errors="surrogateescape") as f:
        f.write(sw)
    before = md5(swp)
    r = run(APPLY, d)
    assert r.returncode == 0, r.stdout + r.stderr
    r = run(RESTORE, d)
    assert r.returncode == 0, r.stdout + r.stderr
    assert md5(swp) == before


def test_restore_strips_sw_block_left_without_backup(tmp_path):
    """State left behind by earlier versions: appended block, no sw.js.bak."""
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    make_fluidd(d)
    swp = os.path.join(d, "sw.js")
    before = md5(swp)
    with open(swp, "a") as f:
        f.write("\n/*qidi_sw_autoupdate*/\nself.skipWaiting();"
                "self.addEventListener('activate',function(){self.clients.claim()});\n")
    r = run(RESTORE, d)
    assert r.returncode == 0, r.stdout + r.stderr
    assert md5(swp) == before


@pytest.mark.parametrize("script", [APPLY, RESTORE], ids=["apply", "restore"])
@pytest.mark.parametrize("live_widget", [False, True], ids=["clean-index", "widget-index"])
def test_stale_widget_backup_is_not_used(tmp_path, script, live_widget):
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    html = make_fluidd(d, bundle="index-NEW99.js")
    ip = os.path.join(d, "index.html")
    with open(ip + ".qidibox.bak", "w") as f:
        f.write(html.replace("index-NEW99", "index-OLD11"))
    if live_widget:
        with open(ip, "w") as f:
            f.write(html.replace("</body>", '<script src="/qidi_box_widget.js"></script></body>'))
    r = run(script, d)
    assert r.returncode == 0, r.stdout + r.stderr
    page = read(ip)
    assert "index-NEW99.js" in page and "index-OLD11" not in page
    assert "qidi_box_widget" not in page and '<div id="app">' in page


def test_failed_rollback_is_reported(tmp_path):
    d = str(tmp_path / "fluidd")
    os.makedirs(d)
    make_fluidd(d)
    bp = os.path.join(d, "assets/index-nyEzQB9T.js")
    # patched marker but no factory backup: neither apply nor rollback can work
    with open(bp, "a") as f:
        f.write("/*qdv2-old*/")
    r = run(APPLY, d)
    assert r.returncode != 0
    assert "rollback failed" in (r.stdout + r.stderr).lower()
