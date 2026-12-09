#!/usr/bin/env python3
"""Standalone USB-C S2 resource-flash module manager for TIDRADIO TD-H9 (0xCC0000..0xCDFFFF only)."""
from __future__ import annotations

import argparse
from hashlib import sha256
import os
from pathlib import Path
import struct
import time

try:
    import serial
    import serial.tools.list_ports
except ImportError:  # Allow offline bundle/CRC testing without pyserial installed
    serial = None  # type: ignore[assignment]

BACKUPS = Path("./backups")

BANK_SIZE = 0x8000
SECTOR = 0x1000
BLOCK = 0x20
STATUS_BASE = 0x4000
DATA_BASE = 0x8000
CONTROL_ADDR = 0x4000
DATA_ADDR = 0x4020

MODULES_DIR = 0xCC0000
MODULES_DATA = 0xCC1000
MODULES_END = 0xCE0000
COMPLETE_OFFSET = SECTOR - BLOCK
RETIRED_OFFSET = 96
RETIRED_MAGIC = 0x58453948  # H9EX
ERASED_CRC = 0xE03E
CHECK_EVERY = 16

MAGIC = b"\x50\x56\x4f\x4a\x48\x5c\x14"
IDENTITY_PREFIX = b"\x54\x44\x48\x39\xff\xff\xff"
DIR_MAGIC = b"H9DATA01"
COMPLETE_STR = b"H9DATA-COMPLETE"

BUNDLE_MAGIC = b"H9MODS01"
BUNDLE_VERSION = 1
HEADER = 16
ENTRY = 32
NAME = 16
LOAD = 0x29F00
SLOT_END = 0x2BF00
MENU_METADATA = b"H9MENU01"
MENU_CATEGORIES = ("", "apps", "games", "tools", "diagnostics", "setup", "aprs")

RESULTS = {
    0: "ok", 1: "bad magic", 2: "flash not ready", 3: "partition refused", 4: "misaligned",
    5: "sector CRC mismatch", 6: "erase verify failed", 7: "not armed", 8: "bad W checksum",
    9: "out of range", 10: "target not erased", 11: "program verify failed", 12: "bad op",
    0xFE: "no command since boot",
}


def crc16(data: bytes) -> int:
    """CRC-16/XMODEM, matching the TD-H9 stub and S2 resource service."""
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def bundle(modules: list[dict]) -> bytes:
    """Pack modules into an H9MODS01 bundle with optional H9MENU01 category trailer."""
    if not 1 <= len(modules) <= 255:
        raise ValueError("a bundle holds 1-255 modules")
    offset = HEADER + ENTRY * len(modules)
    entries, bodies = b"", b""
    for m in modules:
        body, name = m["body"], m["name"].encode("ascii")
        if len(name) > NAME or not body:
            raise ValueError(f"bad module {m['name']!r}")
        if len(body) + m["bss"] > SLOT_END - LOAD or not 0 <= m["entry"] < len(body):
            raise ValueError(f"module {m['name']!r} does not fit the {SLOT_END - LOAD}-byte slot")
        pad = (-offset) % 4
        bodies += b"\xff" * pad
        offset += pad
        entries += name.ljust(NAME, b"\0") + struct.pack(
            "<IIIHH", offset, len(body), m["bss"], m["entry"], crc16(body)
        )
        bodies += body
        offset += len(body)
    categories = bytes(MENU_CATEGORIES.index(m.get("category", "")) for m in modules)
    metadata = MENU_METADATA + categories if any(categories) else b""
    offset += len(metadata)
    data = BUNDLE_MAGIC + struct.pack("<HHI", BUNDLE_VERSION, len(modules), offset) + entries + bodies + metadata
    if len(data) != offset or len(data) > MODULES_END - MODULES_DATA:
        raise ValueError("bundle does not fit the modules slot")
    return data


def parse_bundle(data: bytes) -> list[dict]:
    """Validate and unpack an H9MODS01 bundle."""
    if data[:8] != BUNDLE_MAGIC:
        raise ValueError("not an H9MODS01 bundle")
    version, count, length = struct.unpack_from("<HHI", data, 8)
    if version != BUNDLE_VERSION or not 1 <= count <= 255 or length != len(data):
        raise ValueError("bad bundle header")
    out = []
    trailer = length - len(MENU_METADATA) - count
    has_metadata = (
        trailer >= HEADER + ENTRY * count
        and data[trailer:trailer + len(MENU_METADATA)] == MENU_METADATA
    )
    for i in range(count):
        e = data[HEADER + ENTRY * i:HEADER + ENTRY * (i + 1)]
        offset, size, bss, entry, crc = struct.unpack_from("<IIIHH", e, NAME)
        body = data[offset:offset + size]
        if not (0 < size and size + bss <= SLOT_END - LOAD and entry < size and offset + size <= len(data)):
            raise ValueError(f"bad entry {i}")
        if crc16(body) != crc:
            raise ValueError(f"CRC mismatch in entry {i}")
        category = data[trailer + len(MENU_METADATA) + i] if has_metadata else 0
        if category >= len(MENU_CATEGORIES) or (has_metadata and offset + size > trailer):
            raise ValueError(f"bad menu metadata in entry {i}")
        out.append({
            "name": e[:NAME].rstrip(b"\0").decode("ascii"),
            "offset": offset,
            "size": size,
            "bss": bss,
            "entry": entry,
            "body": body,
            **({"category": MENU_CATEGORIES[category]} if category else {}),
        })
    return out


def find_tdh9_port(explicit: str | None) -> str:
    if serial is None:
        raise RuntimeError("pyserial is required for USB operations (pip install -r tools/requirements.txt)")
    if explicit:
        return explicit
    ports = [p.device for p in serial.tools.list_ports.comports() if p.vid == 0x4C4A and p.pid == 0x4155]
    if len(ports) == 1:
        return ports[0]
    if not ports:
        raise RuntimeError("No TD-H9 USB serial port (VID=4C4A PID=4155) found. Ensure normal mode and USB KISS off.")
    raise RuntimeError(f"Multiple TD-H9 serial ports found {ports}; pass --port")


class UsbS2Radio:
    def __init__(self, port: str):
        if serial is None:
            raise RuntimeError("pyserial is required (pip install pyserial)")
        self.port = port
        self.ser = serial.Serial(port, baudrate=115200, timeout=2.5, write_timeout=2.5)
        self.checksum_mode = "auto"

    def close(self) -> None:
        self.ser.close()

    def read_exact(self, n: int, timeout: float = 2.5) -> bytes:
        old = self.ser.timeout
        self.ser.timeout = timeout
        try:
            data = self.ser.read(n)
            if len(data) != n:
                raise TimeoutError(f"Timed out waiting for radio ({len(data)}/{n} bytes)")
            return data
        finally:
            self.ser.timeout = old

    def read_optional_byte(self, timeout: float = 0.15) -> int | None:
        old = self.ser.timeout
        self.ser.timeout = timeout
        try:
            b = self.ser.read(1)
            return b[0] if len(b) == 1 else None
        finally:
            self.ser.timeout = old

    def send(self, data: bytes) -> None:
        written = self.ser.write(data)
        if written != len(data):
            raise IOError(f"Short serial write {written}/{len(data)}")
        self.ser.flush()

    def expect_ack(self, label: str) -> None:
        r = self.read_exact(1)
        if r[0] != 0x06:
            raise RuntimeError(f"{label}: expected ACK 06, got {r.hex()}")

    def enter_programming(self) -> None:
        self.ser.reset_input_buffer()
        self.checksum_mode = "auto"
        self.send(MAGIC)
        self.expect_ack("Handshake")
        self.send(b"\x02")
        first = self.read_exact(1)[0]
        skipped = 0
        while first == 0x06 and skipped < 4:
            first = self.read_exact(1)[0]
            skipped += 1
        ident = bytes([first]) + self.read_exact(7)
        if ident[:7] != IDENTITY_PREFIX or ident[7] not in (0x4E, 0x48, 0x47):
            raise RuntimeError(f"Unexpected TD-H9 identity: {ident.hex(' ')}")
        self.send(b"\x06")
        self.expect_ack("Enter programming")

    def leave_programming(self) -> None:
        try:
            self.send(b"\x45")
        except Exception:
            pass
        time.sleep(0.3)
        try:
            self.ser.reset_input_buffer()
        except Exception:
            pass

    def read_block(self, addr: int) -> bytes:
        self.send(bytes([0x52, (addr >> 8) & 0xFF, addr & 0xFF, BLOCK]))
        expected = bytes([0x57, (addr >> 8) & 0xFF, addr & 0xFF, BLOCK])
        header = self.read_exact(4)
        if self.checksum_mode != "yes" and header != expected:
            nxt = self.read_exact(1)
            shifted = header[1:] + nxt
            if shifted == expected:
                header = shifted
                self.checksum_mode = "yes"
        if header != expected:
            raise RuntimeError(f"Invalid read header at 0x{addr:04x}: {header.hex(' ')}")
        data = self.read_exact(BLOCK)
        if self.checksum_mode == "yes":
            self.read_exact(1)
        elif self.checksum_mode == "auto":
            self.checksum_mode = "no" if self.read_optional_byte(0.15) is None else "yes"
        return data

    def select_bank(self, bank: int) -> dict:
        b = self.read_block(STATUS_BASE + bank * BLOCK)
        if b[:4] != b"H9RS":
            raise RuntimeError(f"No resource service at status slot (got {b[:4].hex(' ')})")
        if b[4] != 2:
            raise RuntimeError(f"Unsupported resource service version {b[4]} (expected 2)")
        if b[11] != 0x5A:
            raise RuntimeError("Status block trailer mismatch")
        echoed = b[9] | (b[10] << 8)
        if echoed != bank:
            raise RuntimeError(f"Radio selected bank {echoed}, expected {bank}")
        return {
            "version": b[4],
            "ready": b[8] == 1,
            "jedec": list(b[5:8]),
            "bank": echoed,
            "write": {
                "result": b[12],
                "resultText": RESULTS.get(b[12], f"unknown {b[12]}"),
                "programming": b[13] == 2,
                "pointer": b[14] | (b[15] << 8) | (b[16] << 16),
                "operations": b[17],
                "crc": b[18] | (b[19] << 8),
            },
        }

    def check_service(self) -> dict:
        self.enter_programming()
        try:
            return self.select_bank(0)
        finally:
            self.leave_programming()

    def read_range(self, start: int, length: int, label: str = "") -> bytes:
        assert start % BLOCK == 0 and length % BLOCK == 0 and length > 0
        out = bytearray(length)
        offset = 0
        bank = -1
        retries = 0
        self.enter_programming()
        try:
            while offset < length:
                chip = start + offset
                next_bank = chip // BANK_SIZE
                try:
                    if bank != next_bank:
                        st = self.select_bank(next_bank)
                        if not st["ready"]:
                            raise RuntimeError("Flash stopped reporting ready")
                        bank = next_bank
                    out[offset:offset + BLOCK] = self.read_block(DATA_BASE + (chip % BANK_SIZE))
                except Exception as exc:
                    retries += 1
                    if retries > 5:
                        raise
                    print(f"  retry {retries} at 0x{chip:x}: {exc}", flush=True)
                    self.leave_programming()
                    self.enter_programming()
                    bank = -1
                    continue
                offset += BLOCK
                retries = 0
                if label and (offset % 4096 == 0 or offset == length):
                    print(f"\r  {label}: {offset}/{length} B", end="", flush=True)
        finally:
            if label:
                print(flush=True)
            self.leave_programming()
        return bytes(out)

    def send_write(self, addr: int, payload: bytes) -> None:
        assert len(payload) == BLOCK
        chk = sum(payload) & 0xFF
        frame = bytes([0x57, (addr >> 8) & 0xFF, addr & 0xFF, BLOCK]) + payload + bytes([chk])
        self.send(frame)
        self.expect_ack("Write")

    def control_frame(self, op: int, chip_addr: int = 0, crc: int = 0) -> None:
        assert op in (0, 1, 2)
        if op != 0:
            if not (MODULES_DIR <= chip_addr < MODULES_END):
                raise RuntimeError(f"Refusing write outside modules slot: 0x{chip_addr:x}")
            if op == 1 and chip_addr % SECTOR != 0:
                raise RuntimeError(f"Unaligned erase 0x{chip_addr:x}")
            if op == 2 and chip_addr % BLOCK != 0:
                raise RuntimeError(f"Unaligned program 0x{chip_addr:x}")
        payload = bytearray(BLOCK)
        payload[0:4] = b"H9WR"
        payload[4] = op
        payload[5] = chip_addr & 0xFF
        payload[6] = (chip_addr >> 8) & 0xFF
        payload[7] = (chip_addr >> 16) & 0xFF
        payload[8] = crc & 0xFF
        payload[9] = (crc >> 8) & 0xFF
        self.send_write(CONTROL_ADDR, bytes(payload))

    def expect_write(self, chip_addr: int, label: str, check) -> dict:
        st = self.select_bank(chip_addr // BANK_SIZE)
        if st["version"] != 2 or not st["ready"]:
            raise RuntimeError(f"{label}: S2 flash unavailable")
        w = st["write"]
        if w["result"] != 0 or not check(w):
            raise RuntimeError(
                f"{label}: radio reports {w['resultText']} (ptr 0x{w['pointer']:x}, crc 0x{w['crc']:04x})"
            )
        return w

    def erase_sector(self, addr: int, old_crc: int) -> None:
        self.control_frame(1, addr, old_crc)
        self.expect_write(addr, f"Erase 0x{addr:x}", lambda w: w["crc"] == ERASED_CRC)

    def write_data_sector(self, addr: int, old_data: bytes, new_data: bytes) -> None:
        assert len(old_data) == SECTOR and len(new_data) == SECTOR
        if old_data == new_data:
            return
        if any(b != 0xFF for b in old_data):
            self.erase_sector(addr, crc16(old_data))
        if all(b == 0xFF for b in new_data):
            return
        self.control_frame(2, addr)
        self.expect_write(addr, f"Begin 0x{addr:x}", lambda w: w["programming"] and w["pointer"] == addr)
        try:
            for off in range(0, SECTOR, BLOCK):
                self.send_write(DATA_ADDR, new_data[off:off + BLOCK])
                if (off // BLOCK) % CHECK_EVERY == CHECK_EVERY - 1:
                    expect_prog = (off + BLOCK) < SECTOR
                    self.expect_write(
                        addr,
                        f"Program 0x{addr + off:x}",
                        lambda w, e=addr + off + BLOCK, p=expect_prog: w["pointer"] == e and w["programming"] == p,
                    )
        except Exception:
            try:
                self.control_frame(0)
            except Exception:
                pass
            raise

    def write_module_directory(self, old_sector: bytes, new_sector: bytes) -> None:
        if any(b != 0xFF for b in old_sector):
            self.erase_sector(MODULES_DIR, crc16(old_sector))

        def write_part(start_off: int, end_off: int) -> None:
            addr = MODULES_DIR + start_off
            self.control_frame(2, addr)
            try:
                self.expect_write(addr, f"Dir begin 0x{addr:x}", lambda w: w["programming"] and w["pointer"] == addr)
                for off in range(start_off, end_off, BLOCK):
                    self.send_write(DATA_ADDR, new_sector[off:off + BLOCK])
                    self.expect_write(
                        addr,
                        f"Dir program 0x{MODULES_DIR + off:x}",
                        lambda w, e=MODULES_DIR + off + BLOCK: w["programming"] and w["pointer"] == e,
                    )
            finally:
                self.control_frame(0)

        end_off = RETIRED_OFFSET + BLOCK
        if any(b != 0xFF for b in new_sector[RETIRED_OFFSET:end_off]):
            write_part(RETIRED_OFFSET, end_off)
        write_part(0, RETIRED_OFFSET)

    def program_complete(self) -> None:
        addr = MODULES_DIR + COMPLETE_OFFSET
        block = COMPLETE_STR.ljust(BLOCK, b"\x00")
        self.control_frame(2, addr)
        self.expect_write(addr, "Begin COMPLETE", lambda w: w["programming"] and w["pointer"] == addr)
        self.send_write(DATA_ADDR, block)
        self.expect_write(addr, "Program COMPLETE", lambda w: w["pointer"] == addr + BLOCK and not w["programming"])


def is_erased(b: bytes) -> bool:
    return all(x == 0xFF for x in b)


def parse_modules_directory(sector: bytes) -> dict | None:
    if sector[:8] != DIR_MAGIC:
        return None
    count = struct.unpack_from("<I", sector, 80)[0]
    if count != 1:
        return None
    if struct.unpack_from("<H", sector, 92)[0] != crc16(sector[:92]):
        return None
    addr, length = struct.unpack_from("<II", sector, 84)
    if addr != MODULES_DATA or length < 1 or addr + length > MODULES_END:
        return None
    complete = sector[COMPLETE_OFFSET:COMPLETE_OFFSET + len(COMPLETE_STR)] == COMPLETE_STR
    out = {
        "length": length,
        "sha256": sector[16:48],
        "name": sector[48:80].rstrip(b"\x00").decode("utf-8", errors="replace"),
        "address": addr,
        "complete": complete,
        "extent": None,
    }
    if not complete and not is_erased(sector[RETIRED_OFFSET:RETIRED_OFFSET + 10]):
        magic, extent, rcrc = struct.unpack_from("<IIH", sector, RETIRED_OFFSET)
        if magic != RETIRED_MAGIC or extent % SECTOR != 0 or extent < length or addr + extent > MODULES_END:
            return None
        if rcrc != crc16(sector[:RETIRED_OFFSET + 8]):
            return None
        out["extent"] = extent
    return out


def build_directory_sector(pack: bytes, name: str = "H9 modules") -> bytes:
    sector = bytearray(b"\xff" * SECTOR)
    sector[0:8] = DIR_MAGIC
    struct.pack_into("<II", sector, 8, 1, len(pack))
    sector[16:48] = sha256(pack).digest()
    sector[48:80] = name.encode("utf-8")[:32].ljust(32, b"\x00")
    struct.pack_into("<III", sector, 80, 1, MODULES_DATA, len(pack))
    struct.pack_into("<H", sector, 92, crc16(bytes(sector[:92])))
    return bytes(sector)


def read_directory(radio: UsbS2Radio) -> bytes:
    sector = bytearray(b"\xff" * SECTOR)
    sector[0:128] = radio.read_range(MODULES_DIR, 128)
    sector[COMPLETE_OFFSET:SECTOR] = radio.read_range(MODULES_DIR + COMPLETE_OFFSET, BLOCK)
    return bytes(sector)


def sector_len(n: int) -> int:
    return ((n + SECTOR - 1) // SECTOR) * SECTOR


def pad_sectors(data: bytes, total: int) -> bytes:
    return data + b"\xff" * (total - len(data))


def print_bundle_summary(pack: bytes) -> list[dict]:
    mods = parse_bundle(pack)
    print(f"Bundle: {len(pack)} bytes, {len(mods)} module(s), SHA-256: {sha256(pack).hexdigest()}")
    for idx, m in enumerate(mods):
        cat = m.get("category", "-")
        print(
            f"  [{idx}] {m['name']:<16s} size={len(m['body']):>5d} B  bss={m['bss']}  "
            f"entry=0x{m['entry']:04x}  crc=0x{crc16(m['body']):04x}  cat={cat}"
        )
    return mods


def cmd_probe(radio: UsbS2Radio, backup_out: Path) -> int:
    st = radio.check_service()
    print(f"Connected {radio.port}: S2 v{st['version']}, flash ready={st['ready']}, JEDEC={[hex(x) for x in st['jedec']]}")
    if not st["ready"]:
        raise RuntimeError("Resource flash not ready")
    dir_hdr = read_directory(radio)
    d = parse_modules_directory(dir_hdr)
    if not d:
        erased = is_erased(dir_hdr[:128]) and is_erased(dir_hdr[COMPLETE_OFFSET:])
        print(f"Modules directory at 0x{MODULES_DIR:x}: {'ERASED/EMPTY' if erased else 'UNKNOWN DATA'}")
        return 0
    print(f"Directory: name={d['name']!r}, length={d['length']} B, complete={d['complete']}")
    if not d["complete"]:
        print("Modules upload is incomplete.")
        return 0
    read_len = ((d["length"] + BLOCK - 1) // BLOCK) * BLOCK
    raw = radio.read_range(MODULES_DATA, read_len, label="Reading modules")
    pack = raw[:d["length"]]
    if sha256(pack).digest() != d["sha256"]:
        raise RuntimeError("Modules bundle read-back SHA-256 mismatch")
    print_bundle_summary(pack)
    backup_out.parent.mkdir(parents=True, exist_ok=True)
    backup_out.write_bytes(pack)
    print(f"Saved bundle backup to {backup_out}")
    return 0


def read_existing_bundle(radio: UsbS2Radio) -> tuple[dict | None, bytes, list[dict] | None]:
    st = radio.check_service()
    print(f"Connected {radio.port}: S2 v{st['version']}, flash ready={st['ready']}")
    if not st["ready"]:
        raise RuntimeError("Resource flash not ready")

    header = read_directory(radio)
    already = parse_modules_directory(header)

    existing_mods: list[dict] | None = None
    if already and already["complete"]:
        read_len = ((already["length"] + BLOCK - 1) // BLOCK) * BLOCK
        raw = radio.read_range(MODULES_DATA, read_len, label="Reading existing modules")
        old_pack = raw[:already["length"]]
        if sha256(old_pack).digest() != already["sha256"]:
            raise RuntimeError("Existing bundle SHA-256 mismatch")
        BACKUPS.mkdir(parents=True, exist_ok=True)
        orig_backup = BACKUPS / "original-h9_modules.bin"
        if not orig_backup.exists():
            orig_backup.write_bytes(old_pack)
            print(f"Saved original modules backup: {orig_backup}")
        existing_mods = parse_bundle(old_pack)
    elif is_erased(header[:128]) and is_erased(header[COMPLETE_OFFSET:]):
        existing_mods = None
    else:
        raise RuntimeError("Modules directory is neither complete nor erased; refusing to overwrite")

    return already, header, existing_mods


def upload_bundle(radio: UsbS2Radio, already: dict | None, header: bytes, merged: list[dict]) -> int:
    new_pack = bundle(merged)
    print("\n--- Staged bundle ---")
    print_bundle_summary(new_pack)
    BACKUPS.mkdir(parents=True, exist_ok=True)
    staged_path = BACKUPS / "staged-h9_modules.bin"
    staged_path.write_bytes(new_pack)

    dir_target = build_directory_sector(new_pack, "H9 modules")
    former_size = already["extent"] if (already and already["extent"]) else sector_len(already["length"] if already else 0)
    data_span = max(sector_len(len(new_pack)), former_size)
    if MODULES_DATA + data_span > MODULES_END:
        raise RuntimeError("Bundle exceeds 0xCC1000..0xCE0000 modules slot")
    if former_size > sector_len(len(new_pack)):
        dir_mut = bytearray(dir_target)
        struct.pack_into("<II", dir_mut, RETIRED_OFFSET, RETIRED_MAGIC, former_size)
        struct.pack_into("<H", dir_mut, RETIRED_OFFSET + 8, crc16(bytes(dir_mut[:RETIRED_OFFSET + 8])))
        dir_target = bytes(dir_mut)

    data_target = pad_sectors(new_pack, data_span)
    print(f"\nChecking target sectors: dir 0x{MODULES_DIR:x} (4096 B) + data 0x{MODULES_DATA:x} ({data_span} B)...")
    cur_dir = radio.read_range(MODULES_DIR, SECTOR, label="Check dir")
    cur_data = radio.read_range(MODULES_DATA, data_span, label="Check data")

    if cur_dir[:128] != header[:128] or cur_dir[COMPLETE_OFFSET:] != header[COMPLETE_OFFSET:]:
        raise RuntimeError("Directory changed during preparation; aborting")

    owned_end = MODULES_DATA + former_size if already else MODULES_DATA
    for off in range(0, data_span, SECTOR):
        addr = MODULES_DATA + off
        sec = cur_data[off:off + SECTOR]
        if not is_erased(sec) and addr >= owned_end:
            raise RuntimeError(f"Sector 0x{addr:x} holds unowned data; refusing to overwrite")

    need_dir_write = (cur_dir != dir_target)
    changed_data_offsets = [
        off for off in range(0, data_span, SECTOR)
        if cur_data[off:off + SECTOR] != data_target[off:off + SECTOR]
    ]
    print(f"Plan: dir_write={need_dir_write}, data_sectors_to_write={len(changed_data_offsets)}")

    if need_dir_write or changed_data_offsets:
        radio.enter_programming()
        try:
            if need_dir_write:
                print(f"Writing directory 0x{MODULES_DIR:x}...", flush=True)
                radio.write_module_directory(cur_dir, dir_target)
            for idx, off in enumerate(changed_data_offsets, 1):
                addr = MODULES_DATA + off
                print(f"Writing data sector {idx}/{len(changed_data_offsets)} at 0x{addr:x}...", flush=True)
                radio.write_data_sector(addr, cur_data[off:off + SECTOR], data_target[off:off + SECTOR])
        finally:
            radio.leave_programming()

    print("Verifying full read-back...", flush=True)
    chk_data = radio.read_range(MODULES_DATA, data_span, label="Verify data")
    if chk_data != data_target:
        raise RuntimeError("Data read-back mismatch!")
    chk_dir = radio.read_range(MODULES_DIR, SECTOR, label="Verify dir")
    if chk_dir[:COMPLETE_OFFSET] != dir_target[:COMPLETE_OFFSET]:
        raise RuntimeError("Directory read-back mismatch!")
    parsed_chk = parse_modules_directory(chk_dir)
    if not parsed_chk:
        raise RuntimeError("Directory verification failed!")

    if not parsed_chk["complete"]:
        print("Writing H9DATA-COMPLETE marker...", flush=True)
        radio.enter_programming()
        try:
            radio.program_complete()
        finally:
            radio.leave_programming()
        final_dir = read_directory(radio)
        final_parsed = parse_modules_directory(final_dir)
        if not final_parsed or not final_parsed["complete"]:
            raise RuntimeError("Directory did not read back as COMPLETE!")

    print("SUCCESS: h9_modules.bin uploaded, read-back verified, and marked COMPLETE (app.bin untouched).")
    return 0


def cmd_install(radio: UsbS2Radio, h9mod_paths: list[Path], seed_menu: Path | None) -> int:
    already, header, existing_mods = read_existing_bundle(radio)
    if existing_mods is None:
        if seed_menu is None:
            toolbox = os.environ.get("H9_TOOLBOX")
            if toolbox:
                cand = Path(toolbox) / "firmware-research" / "module-loader" / "releases" / "0.1.10-rc.11" / "apps" / "menu.h9mod"
                if cand.is_file():
                    seed_menu = cand
        if seed_menu is None or not seed_menu.is_file():
            raise RuntimeError("Modules slot is empty; provide --seed-menu <menu.h9mod> or set H9_TOOLBOX")
        print(f"Modules slot is empty; seeding module 0 from {seed_menu.name}")
        existing_mods = parse_bundle(seed_menu.read_bytes())

    merged = list(existing_mods)
    for mp in h9mod_paths:
        incoming = parse_bundle(mp.read_bytes())
        if len(incoming) != 1:
            raise RuntimeError(f"{mp.name} holds {len(incoming)} modules; expected 1")
        mod = incoming[0]
        replaced = False
        for i in range(1, len(merged)):
            if merged[i]["name"] == mod["name"]:
                merged[i] = mod
                replaced = True
                print(f"Replacing module [{i}] {mod['name']} ({len(mod['body'])} B)")
                break
        if not replaced:
            merged.append(mod)
            print(f"Appending module [{len(merged) - 1}] {mod['name']} ({len(mod['body'])} B)")

    return upload_bundle(radio, already, header, merged)


def cmd_remove(radio: UsbS2Radio, names: list[str]) -> int:
    already, header, existing_mods = read_existing_bundle(radio)
    if not existing_mods:
        raise RuntimeError("Modules slot is empty; nothing to remove")

    targets = {n.strip().casefold() for n in names if n.strip()}
    if not targets:
        raise RuntimeError("No module names specified")

    kept: list[dict] = [existing_mods[0]]
    removed: list[dict] = []
    for i, mod in enumerate(existing_mods):
        if i == 0:
            if mod["name"].strip().casefold() in targets:
                raise RuntimeError(f"Refusing to remove protected module [0] {mod['name']}")
            continue
        if mod["name"].strip().casefold() in targets:
            removed.append(mod)
            print(f"Removing module [{i}] {mod['name']} ({len(mod['body'])} B)")
        else:
            kept.append(mod)

    if not removed:
        available = ", ".join(m["name"] for m in existing_mods[1:])
        raise RuntimeError(f"No matching modules found for {names}. Available: {available}")

    missing = targets - {m["name"].strip().casefold() for m in removed}
    if missing:
        print(f"Warning: not found in bundle: {sorted(missing)}")

    return upload_bundle(radio, already, header, kept)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", help="Serial COM/tty port (auto-detected by VID=4C4A PID=4155 if omitted)")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p_probe = sub.add_parser("probe")
    p_probe.add_argument("--backup-out", type=Path, default=BACKUPS / "original-h9_modules.bin")
    p_inst = sub.add_parser("install")
    p_inst.add_argument("h9mods", nargs="+", type=Path)
    p_inst.add_argument("--seed-menu", type=Path, help="Optional menu.h9mod if the radio's modules slot is empty")
    p_rem = sub.add_parser("remove")
    p_rem.add_argument("names", nargs="+")

    args = parser.parse_args()
    port = find_tdh9_port(args.port)
    radio = UsbS2Radio(port)
    try:
        if args.cmd == "probe":
            return cmd_probe(radio, args.backup_out)
        if args.cmd == "install":
            return cmd_install(radio, args.h9mods, args.seed_menu)
        if args.cmd == "remove":
            return cmd_remove(radio, args.names)
    finally:
        radio.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
