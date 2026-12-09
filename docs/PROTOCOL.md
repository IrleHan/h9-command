# H9LINK Protocol Specification (Over KISS Framing)

`PHONE LINK` (`phone_link.h9mod`) communicates with **H9 Command** over KISS framing (`0xC0` FEND, `0xDB` FESC, `0xDC` TFEND, `0xDD` TFESC).

## Transports

1. **USB-C CDC Serial**
   - `VID = 0x4C4A`, `PID = 0x4155`, `115200` baud, 8N1 (`DTR=1, RTS=1`)
2. **Bluetooth Low Energy (BLE GATT)**
   - **Service UUID:** `00000001-ba2a-46c9-ae49-01b0961f68bb`
   - **Write Characteristic:** `00000002-ba2a-46c9-ae49-01b0961f68bb`
   - **Notify Characteristic:** `00000003-ba2a-46c9-ae49-01b0961f68bb` (CCCD `00002902-0000-1000-8000-00805f9b34fb`)

> **Hardware Note:** The TD-H9 USB-C interface exposes USB CDC serial only (no USB Audio class). Voice RX/TX audio uses the radio's speaker/microphone (or Bluetooth audio if paired separately).

## KISS Channels

- `cmd = 0x00` (**KISS DATA**): Bidirectional raw AX.25 UI frames (min `15` bytes, max `329` bytes raw / `511` bytes escaped modem burst on TX).
- `cmd = 0x06` (**SET_HARDWARE**): `H9LINK` binary control/telemetry messages starting with ASCII magic `'H','L'` (`0x48, 0x4C`), `u8 opcode`, followed by little-endian payload.

## Commands (Phone -> Radio)

| Opcode | Name | Payload |
|---|---|---|
| `0x01` | `PING` | *(none)* — triggers immediate `0x81 STATUS` |
| `0x02` | `TUNE` | `u32 freq10`, `u8 am` (`0=FM, 1=AM`), `u8 spk` (`0/1`) |
| `0x03` | `SPEC_START` | `u32 start10`, `u32 step10`, `u16 bins` (`10..240`), `u8 am` |
| `0x04` | `SPEC_STOP` | *(none)* |
| `0x05` | `APRS_MODE` | `u32 freq10`, `u8 spk` — tunes FM & routes BK4819 AF to AFSK modem |
| `0x06` | `CATCH_START` | `u8 band` (`0=ALL`, `1=VHF`, `2=UHF`) |
| `0x07` | `SET_AUDIO` | `u8 spk` (`0/1`) |
| `0x08` | `VOICE_PTT` | `u8 on` (`0/1`), `u32 freq10` (band-locked + 20s radio watchdog) |

*Frequency units (`freq10`):* `10 Hz` units (e.g., `144.80000 MHz = 14480000`). Valid RX range: `1800000..60000000` (`18–600 MHz`).

## Telemetry & Responses (Radio -> Phone)

| Opcode | Name | Payload |
|---|---|---|
| `0x81` | `STATUS` | `u8 ver(1)`, `u8 mode`, `u32 freq10`, `u8 am`, `u8 spk`, `u8 rssi_db`, `u8 noise`, `u16 tone`, `u8 tx_on`, `u8 xport` (`0=NONE,1=USB,2=BLE`) |
| `0x83` | `SPEC_CHUNK` | `u16 offset`, `u16 total`, `u32 start10`, `u32 step10`, `u8 bins_db[]` (up to 40 bins per frame) |
| `0x85` | `GPS_NMEA` | ASCII NMEA sentence (`$GPRMC` / `$GNRMC` / `$GPGGA` / `$GNGGA`) |
| `0x86` | `CATCH_HIT` | `u32 freq10`, `u16 tone` (`0xFFFF` none, `<0x8000` CTCSS tenths Hz, `>=0x8000` DCS), `u8 rssi_db` |
| `0x88` | `TX_ACK` | `u8 ok` (`0/1`), `u8 code` (`0=APRS OK`, `1=BAD_BAND`, `2=PTT_ON`, `3=PTT_OFF`, `4=BURST_TOO_LONG`) |

## TX Safety Policy
Both the Android app (`KissCodec.isTxBandAllowed`) and `phone_link.c` (`tx_band_allowed`) independently enforce transmit limits to `144.000–148.000 MHz` and `430.000–440.000 MHz`. Radio firmware also enforces a 20-second PTT watchdog and automatically drops PTT if the USB/BLE connection is lost.
