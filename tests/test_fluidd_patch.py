"""Golden-fixture tests for the Fluidd patcher chain (box21+ behaviour)."""
from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "installer", "fluidd"))
import patch_fluidd_box as pfb  # noqa: E402
import patch_qidi_box_control as pbc  # noqa: E402

FACTORY = os.path.join(os.environ.get("QIDI_FLUIDD_FIXTURES", ""), "index-nyEzQB9T.js")
pytestmark = pytest.mark.skipif(not os.path.isfile(FACTORY), reason="factory bundle fixture not present")


def test_patch_chain_deterministic_and_idempotent():
    base = open(FACTORY, encoding="utf-8", errors="replace").read()
    out1 = pbc.patch_control(pfb.patch_bundle(base))
    out2 = pbc.patch_control(pfb.patch_bundle(base))
    assert out1 == out2
    assert pbc.patch_control(out1) is None  # already patched
    # review fixes are present in the generated bundle
    assert "printerPaused||e.isOperating" in out1          # LOAD/EJECT gates
    assert 'window.confirm((t===1?"EJECT":"LOAD")' in out1  # confirm in handler
    assert "pollSeq" in out1 and "startBlock" in out1       # card guards
    assert "Keep dry" in out1 and "QD_KEEP_API" in out1     # keep-dry remote
    assert "rotationBlocked" in out1
    import hashlib
    assert pbc.sw_revision(out1) == "qdv2-6-qidibox-" + hashlib.sha256(out1.encode("utf-8")).hexdigest()[:10]
    assert pbc.sw_revision(out1) != pbc.sw_revision(out2 + "/*x*/")  # content-derived


def test_patched_bundle_syntax(tmp_path):
    if not shutil.which("node"):
        pytest.skip("node not installed")
    base = open(FACTORY, encoding="utf-8", errors="replace").read()
    out = pbc.patch_control(pfb.patch_bundle(base))
    f = tmp_path / "bundle.js"
    f.write_text(out, encoding="utf-8")
    r = subprocess.run(["node", "--check", str(f)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


@pytest.fixture(scope="module")
def patched_bundle(tmp_path_factory):
    base = open(FACTORY, encoding="utf-8", errors="replace").read()
    f = tmp_path_factory.mktemp("bundle") / "bundle.js"
    f.write_text(pbc.patch_control(pfb.patch_bundle(base)), encoding="utf-8")
    return f


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
@pytest.mark.parametrize("case", ["unload_only_loaded_slot", "rfid_blocked_when_busy",
                                  "rack_editable", "auto_uses_live_identity"])
def test_box_gates(patched_bundle, case):
    harness = os.path.join(ROOT, "tests", "box_gate_harness.js")
    r = subprocess.run(["node", harness, str(patched_bundle), case], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
