# H9LINK Protocol Specification (Over KISS Framing)

`PHONE LINK` (`phone_link.h9mod`) communicates with **H9 Command** over KISS framing (`0xC0` FEND, `0xDB` FESC, `0xDC` TFEND, `0xDD` TFESC).

## Transport

1. **Bluetooth Low Energy (BLE GATT KISS)**
   - **Service UUID:** `00000001-ba2a-46c9-ae49-01b0961f68bb`
   - **Write Characteristic:** `00000002-ba2a-46c9-ae49-01b0961f68bb`
   - **Notify Characteristic:** `00000003-ba2a-46c9-ae49-01b0961f68bb` (CCCD `00002902-0000-1000-8000-00805f9b34fb`)

> **Hardware Note:** As of `v1.5.1`, `H9 Command` uses Bluetooth LE exclusively for live phone-to-radio control and bidirectional voice audio (and keeps USB-C KISS mode disabled so charging/powering the TD-H9 over USB-C never interferes with BLE). The USB-C port is reserved for PC `.h9mod` installation via `tools/h9_usb_modules.py`. When `PHONE AUDIO` is enabled, the radio mutes `PA3` speaker amplifier & routes BK4819 AF RX into BR23 `PC6` (`PA0=0`, `adc_mask=0x00`, `rx_gain=0..14`), streaming **8 kHz 4-bit IMA-ADPCM** frames (`160` samples / `84 B`, `20 ms`) over BLE GATT.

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
| `0x08` | `VOICE_PTT` | `u8 on` (`0/1`), `u32 freq10` (band-locked + 20s radio watchdog; preserves `RF_CFG` split TX & tone via `PL_SKIP_RELOAD=1`; starts TX DAC when Phone Audio active) |
| `0x09` | `AUDIO_CFG` | `u8 enable` (`0/1`), `u8 squelch_db` (`0..90`), `u8 adc_mask` (`0x00` `PC6 + PA0=0`), `u8 rx_gain` (`0..14`), `u8 tx_vol` (`0..30`), `u8 ble_chunk` (`20..180`) |
| `0x0A` | `AUDIO_TX` | `u8 seq`, `u8 step_idx` (`0..88`), `i16 pred`, `u8 adpcm_nibbles[]` (low-nibble first, `84 B` per `20 ms` frame @ `8 kHz`) |
| `0x0B` | `RF_CFG` | `u32 tx_freq10` (`0`=simplex), `u16 rx_tone_bcd` (`0xFFFF`=off, `0x0885`=CTCSS, `0x8023`/`0xC023`=DCS N/I), `u16 tx_tone_bcd`, `u8 narrow` (`0=WIDE,1=NARROW`), `u8 power` (`0=LOW,1=MID,2=HIGH`) |
| `0x0C` | `CH_READ` | `u8 start_ch` (`1..199`), `u8 count` (`1..8`) — reads occupied channels from flash partition 4 (`0x8C CH_DATA` replies) |

*Frequency units (`freq10`):* `10 Hz` units (e.g., `144.80000 MHz = 14480000`). Valid RX range: `1800000..60000000` (`18–600 MHz`).

## Telemetry & Responses (Radio -> Phone)

| Opcode | Name | Payload |
|---|---|---|
| `0x81` | `STATUS` | `u8 ver(1)`, `u8 mode`, `u32 freq10`, `u8 am`, `u8 spk`, `u8 rssi_db`, `u8 noise`, `u16 tone`, `u8 tx_on`, `u8 xport` (`0=NONE,2=BLE`) |
| `0x83` | `SPEC_CHUNK` | `u16 offset`, `u16 total`, `u32 start10`, `u32 step10`, `u8 bins_db[]` (up to 40 bins per frame) |
| `0x85` | `GPS_NMEA` | ASCII NMEA sentence (`$GPRMC` / `$GNRMC` / `$GPGGA` / `$GNGGA`) |
| `0x86` | `CATCH_HIT` | `u32 freq10`, `u16 tone` (`0xFFFF` none, `<0x8000` CTCSS tenths Hz, `>=0x8000` DCS), `u8 rssi_db` |
| `0x88` | `TX_ACK` | `u8 ok` (`0/1`), `u8 code` (`0=APRS OK`, `1=BAD_BAND`, `2=PTT_ON`, `3=PTT_OFF`, `4=BURST_TOO_LONG`) |
| `0x89` | `AUDIO_RX` | `u8 seq`, `u8 step_idx` (`0..88`), `i16 pred`, `u8 adpcm_nibbles[]` (`84 B` for `160` samples @ `8 kHz` IMA-ADPCM) |
| `0x8A` | `AUDIO_STAT` | `u8 flags` (`bit0=en`, `bit1=adc_on`, `bit2=tx_dac_on`, `bit3=sq_open`), `u8 adc_err`, `u8 adc_mask`, `u8 peak_pct`, `u16 bk_mic_lvl` (`BK4819 reg 0x64` TX mic level) |
| `0x8C` | `CH_DATA` | `u8 ch_num` (`1..199`), `u8 eeprom_rec[16]` (packed BCD RX/TX freq, tones, AM/narrow/power), `char name[8]` |

## TX Safety Policy
Both the Android app (`KissCodec.isTxBandAllowed`) and `phone_link.c` (`tx_band_allowed`) independently enforce transmit limits to `144.000–148.000 MHz` and `430.000–440.000 MHz`. Radio firmware also enforces a 20-second PTT watchdog and automatically drops PTT if the BLE connection is lost.
