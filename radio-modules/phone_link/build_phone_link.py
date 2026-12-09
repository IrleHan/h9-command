#!/usr/bin/env python3
"""Compile and package PHONE LINK as a standalone .h9mod module (API 5, 0x29F00)."""
from __future__ import annotations

from hashlib import sha256
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
import os; ML = Path(os.environ.get("H9_TOOLBOX", str(HERE.parents[1] / "h9toolbox"))) / "firmware-research" / "module-loader"
COMMON = ML / "modules" / "common"
ISA = ML.parent / "brick-breaker" / "tools" / "pi32v2-isa"
CLANG = Path(os.environ.get("H9_CLANG", "clang"))

sys.path.insert(0, str(ML))
sys.path.insert(0, str(ISA))
import build  # noqa: E402
from pi32v2isa import elf  # noqa: E402

LOAD = build.LOAD          # 0x29F00
PL_RAM_BYTES = 0x440       # shared state tail below 0x2BEE0
MAX_BYTES = 0x1FE0 - PL_RAM_BYTES  # 7072 B max code+rodata so state tail is untouched


def compile_c_win(source: Path, out: Path) -> Path:
    obj = out / (source.stem + ".o")
    cmd = [
        str(CLANG),
        *build.C_FLAGS,
        "-DH9_FLASH_HELPERS",
        "-I", str(COMMON),
        "-I", str(ML),
        "-c", str(source),
        "-o", str(obj),
    ]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(f"clang failed:\n{r.stdout}{r.stderr}")
    prog = elf.read(obj.read_bytes())
    bad = [s for s in prog.sections if s.name.startswith((".data", ".bss", ".sdata", ".sbss")) and s.length]
    if bad:
        raise RuntimeError(f"{source.name} emitted forbidden sections: {[(s.name, s.length) for s in bad]}")
    return obj


def make_api5_calls(out: Path) -> Path:
    origin = build.IMAGE_BASE + build.FLASH_HELPERS
    lines = [
        f".equ MODULE_FLASH_API, {build.FLASH_HELPERS_API}\n",
        (ML / "src" / "flash_module.s").read_text(encoding="utf-8"),
        "\n",
    ]
    for idx, (name, args) in enumerate(build.FLASH_EXPORTS):
        target = origin + 4 * idx
        bridge = "flash_call_r3" if args >= 4 else "flash_call"
        lines.append(f"    {bridge} {name}, {target:#x}\n")
    src = out / "module_flash_calls.s"
    src.write_text("".join(lines), encoding="utf-8")
    return build.assemble(src, out)


def main() -> int:
    out = HERE / "build"
    out.mkdir(parents=True, exist_ok=True)
    calls_obj = make_api5_calls(out)
    io_obj = build.assemble(HERE / "phone_link_io.s", out)
    c_obj = compile_c_win(HERE / "phone_link.c", out)

    prog = build.link([c_obj, io_obj, calls_obj], LOAD, "module_flash_entry", out, "phone_link")
    body = build.text_of(prog, LOAD)
    entry_off = prog.entry - LOAD

    if len(body) > MAX_BYTES:
        raise RuntimeError(f"PHONE LINK ({len(body)} B) exceeds {MAX_BYTES} B limit")

    mod = {
        "name": "PHONE LINK",
        "body": body,
        "bss": 0,
        "entry": entry_off,
        "category": "tools",
    }
    pkg = build.bundle([mod])
    parsed = build.parse_bundle(pkg)
    assert len(parsed) == 1 and parsed[0]["body"] == body

    h9mod_path = out / "phone_link.h9mod"
    h9mod_path.write_bytes(pkg)

    print(f"Module:       {mod['name']} (category={mod['category']})")
    print(f"Link origin:  0x{LOAD:05X}")
    print(f"Entry offset: 0x{entry_off:04X} (CPU 0x{prog.entry:05X})")
    print(f"Code+rodata:  {len(body)} B / {MAX_BYTES} B max ({MAX_BYTES - len(body)} B free)")
    print(".data/.bss:   0 B (verified)")
    print(f"CRC-16:       0x{build.crc16(body):04X}")
    print(f".h9mod size:  {len(pkg)} B")
    print(f".h9mod SHA256:{sha256(pkg).hexdigest()}")
    print(f"Output:       {h9mod_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
