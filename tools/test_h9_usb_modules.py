#!/usr/bin/env python3
"""Offline unit tests for tools/h9_usb_modules.py and prebuilt releases/*.h9mod."""
from __future__ import annotations

from pathlib import Path
import unittest

import h9_usb_modules as mgr

REPO = Path(__file__).resolve().parents[1]
RELEASES = REPO / "releases"


class BundleAndReleaseTests(unittest.TestCase):
    def test_crc16_xmodem_vector(self):
        self.assertEqual(mgr.crc16(b"123456789"), 0x31C3)

    def test_bundle_roundtrip_with_category(self):
        mod = {"name": "PHONE LINK", "body": b"\x00\x01\x02\x03", "bss": 0, "entry": 0, "category": "tools"}
        packed = mgr.bundle([mod])
        parsed = mgr.parse_bundle(packed)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0]["name"], "PHONE LINK")
        self.assertEqual(parsed[0]["category"], "tools")
        self.assertEqual(parsed[0]["body"], b"\x00\x01\x02\x03")

    def test_all_prebuilt_h9mods_are_valid(self):
        expected = {
            "phone_link.h9mod": ("PHONE LINK", "tools"),
            "band_scope.h9mod": ("BAND SCOPE", "tools"),
            "smart_scan.h9mod": ("SMART SCAN", "tools"),
            "freq_catch.h9mod": ("FREQ CATCH", "tools"),
            "aprs.h9mod": ("APRS", ""),
            "aprs_rad.h9mod": (".APRS RAD", ""),
            "aprs_tx.h9mod": (".APRS TX", ""),
            "aprs_cfg.h9mod": (".APRS CFG", ""),
        }
        for filename, (mod_name, cat) in expected.items():
            path = RELEASES / filename
            self.assertTrue(path.is_file(), f"Missing release module: {filename}")
            mods = mgr.parse_bundle(path.read_bytes())
            self.assertEqual(len(mods), 1)
            self.assertEqual(mods[0]["name"], mod_name)
            self.assertEqual(mods[0].get("category", ""), cat)
            self.assertEqual(mods[0]["bss"], 0)
            self.assertLessEqual(len(mods[0]["body"]), 8160)


if __name__ == "__main__":
    unittest.main()
