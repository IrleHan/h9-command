#!/usr/bin/env python3
"""Compile and package the 4-module English APRS Hub (API 5, 0x29F00)."""
from __future__ import annotations

from hashlib import sha256
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
import os; ML = Path(os.environ.get("H9_TOOLBOX", str(HERE.parents[1] / "h9toolbox"))) / "firmware-research" / "module-loader"
COMMON = ML / "modules" / "common"
APRS = ML / "modules" / "aprs"
ISA = ML.parent / "brick-breaker" / "tools" / "pi32v2-isa"
CLANG = Path(os.environ.get("H9_CLANG", "clang"))

sys.path.insert(0, str(ML))
sys.path.insert(0, str(ISA))
import build  # noqa: E402
from pi32v2isa import elf  # noqa: E402

LOAD = build.LOAD          # 0x29F00
MAX_BYTES = 0x1BA0         # 7072 B (leaves 0x440 B shared hub + 0x20 B request)


def compile_c_win(source: Path, out: Path, obj_name: str, defs: list[str]) -> Path:
    obj = out / obj_name
    cmd = [
        str(CLANG),
        *build.C_FLAGS,
        "-DH9_FLASH_HELPERS",
        *defs,
        "-I", str(COMMON),
        "-I", str(HERE),
        "-I", str(APRS),
        "-c", str(source),
        "-o", str(obj),
    ]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(f"clang failed on {source.name}:\n{r.stdout}{r.stderr}")
    prog = elf.read(obj.read_bytes())
    bad = [s for s in prog.sections if s.name.startswith((".data", ".bss", ".sdata", ".sbss")) and s.length]
    if bad:
        raise RuntimeError(f"{source.name} emitted forbidden sections: {[(s.name, s.length) for s in bad]}")
    return obj


def make_api5_calls(out: Path) -> Path:
    origin = build.IMAGE_BASE + build.FLASH_HELPERS
    lines = [f".equ MODULE_FLASH_API, {build.FLASH_HELPERS_API}\n",
             (ML / "src" / "flash_module.s").read_text(encoding="utf-8"), "\n"]
    for idx, (name, args) in enumerate(build.FLASH_EXPORTS):
        target = origin + 4 * idx
        bridge = "flash_call_r3" if args >= 4 else "flash_call"
        lines.append(f"    {bridge} {name}, {target:#x}\n")
    src = out / "module_flash_calls.s"
    src.write_text("".join(lines), encoding="utf-8")
    return build.assemble(src, out)


def build_one(
    stem: str,
    mod_name: str,
    c_src: Path,
    category: str,
    common_defs: list[str],
    extra_objs: list[Path],
    calls_obj: Path,
    io_obj: Path,
    out: Path,
) -> Path:
    mod_obj = compile_c_win(c_src, out, f"mod_{stem}.o", [])
    com_obj = compile_c_win(HERE / "aprs_hub_common.c", out, f"com_{stem}.o", common_defs)
    prog = build.link([mod_obj, com_obj, *extra_objs, io_obj, calls_obj], LOAD, "module_flash_entry", out, stem)
    body = build.text_of(prog, LOAD)
    entry_off = prog.entry - LOAD

    if len(body) > MAX_BYTES:
        raise RuntimeError(f"{mod_name} ({len(body)} B) exceeds {MAX_BYTES} B limit")

    mod = {
        "name": mod_name,
        "body": body,
        "bss": 0,
        "entry": entry_off,
        "category": category,
    }
    pkg = build.bundle([mod])
    parsed = build.parse_bundle(pkg)
    assert len(parsed) == 1 and parsed[0]["body"] == body

    h9mod_path = out / f"{stem}.h9mod"
    h9mod_path.write_bytes(pkg)
    print(f"{mod_name:<12s} {len(body):4d}/{MAX_BYTES} B ({MAX_BYTES - len(body):4d} free)  "
          f"entry=0x{entry_off:04x}  crc=0x{build.crc16(body):04x}  sha={sha256(pkg).hexdigest()[:12]}")
    return h9mod_path


def main() -> int:
    out = HERE / "build"
    out.mkdir(parents=True, exist_ok=True)
    calls_obj = make_api5_calls(out)
    io_obj = build.assemble(HERE / "aprs_hub_io.s", out)
    aprs_tx_obj = compile_c_win(APRS / "aprs_tx.c", out, "aprs_tx_lib.o", [])

    build_one(
        "aprs", "APRS", HERE / "aprs_hub_rx.c", "",
        ["-DHUB_WITH_HOME", "-DHUB_WITH_TUNE", "-DHUB_WITH_RING", "-DHUB_WITH_GEO", "-DHUB_WITH_DIST", "-DHUB_WITH_AGE"],
        [], calls_obj, io_obj, out,
    )
    build_one(
        "aprs_rad", ".APRS RAD", HERE / "aprs_hub_rad.c", "",
        ["-DHUB_WITH_GPS", "-DHUB_WITH_GEO", "-DHUB_WITH_DEG", "-DHUB_WITH_COORD", "-DHUB_WITH_AGE"],
        [], calls_obj, io_obj, out,
    )
    build_one(
        "aprs_tx", ".APRS TX", HERE / "aprs_hub_tx.c", "",
        ["-DHUB_WITH_TUNE", "-DHUB_WITH_PTT", "-DHUB_WITH_META", "-DHUB_WITH_COORD", "-DHUB_WITH_GPS", "-DHUB_WITH_EDIT"],
        [aprs_tx_obj], calls_obj, io_obj, out,
    )
    build_one(
        "aprs_cfg", ".APRS CFG", HERE / "aprs_hub_cfg.c", "",
        ["-DHUB_WITH_TUNE", "-DHUB_WITH_META", "-DHUB_WITH_FRQSTR", "-DHUB_WITH_EDIT"],
        [], calls_obj, io_obj, out,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
