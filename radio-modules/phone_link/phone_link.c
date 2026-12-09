/* PHONE LINK: Live USB-C CDC & Bluetooth LE RF Transceiver Head for TD-H9.
 * Linked at 0x29F00 using API 5 helpers; zero .data/.bss, <= 8160 B. */
#include <stdint.h>
#include "app_theme.h"
#include "h9mod.h"
#include "ble-kiss/stream.h"

void *memcpy(void *dst, const void *src, unsigned n);
void *memset(void *dst, int value, unsigned n);

unsigned pl_read_reg(unsigned reg);
void pl_write_reg(unsigned reg, unsigned value);
void pl_retune(void);
void pl_filter(unsigned frequency);
void pl_af_select(unsigned mode);
void pl_speaker(unsigned on);
void pl_wake(void);
void pl_internal_spk(unsigned enabled);
void pl_kiss_tx(const void *data, unsigned length);
void pl_ptt_press(void);
void pl_ptt_release(unsigned arg);
int pl_ble_send(unsigned attr_handle, const void *data, unsigned length);
unsigned pl_ble_cccd(unsigned attr_handle);
unsigned pl_usb_write(const void *data, unsigned length);
unsigned pl_usb_kiss_mode(unsigned toggle);
void pl_lock(void);
void pl_unlock(void);

#define PL_TICK        (*(const volatile uint32_t *)0x1D8B0u)
#define PL_MOD         (*(volatile uint8_t *)(0x11AD0u + 37u))
#define PL_FREQ        (*(volatile uint32_t *)(0x11AD0u + 0x1BCu))
#define PL_BAND        (*(volatile uint8_t *)(0x11AD0u + 0x10CDu))
#define PL_RX_FREQ     (*(volatile uint32_t *)0x11C8Cu)
#define PL_TX_FREQ     (*(volatile uint32_t *)0x11C9Cu)
#define PL_SKIP_RELOAD (*(volatile uint8_t *)0x11AFDu)
#define PL_RF_ASLEEP   (*(const volatile uint8_t *)0x11B01u)
#define PL_SPK_STATE   (*(const volatile uint8_t *)0x11B4Du)
#define PL_SHIFT_MODE  (*(volatile uint8_t *)0x12259u)
#define PL_TALKAROUND  (*(volatile uint8_t *)0x12BBAu)
#define PL_BT_SPK      (*(const volatile uint8_t *)(0xC0F0u + 204u))
#define PL_BLE_HANDLE  (*(const volatile uint16_t *)0x11B5Au)
#define PL_PROGRAMMING (*(const volatile uint32_t *)0x11E64u)
#define PL_TRIM_UHF    (*(const volatile int16_t *)0x12136u)
#define PL_TRIM_VHF    (*(const volatile int16_t *)0x12138u)
#define PL_GPIO_OUT    (*(volatile uint32_t *)0x1E5000u)
#define PL_GPIO_DIR    (*(volatile uint32_t *)0x1E5008u)

#define PL_RING        ((const volatile uint8_t *)0x16634u)
#define PL_RING_WRITE  (*(const volatile uint16_t *)0x16E34u)
#define PL_RING_READ   (*(volatile uint16_t *)0x16E36u)
#define PL_RING_MASK   2047u

#define PL_CTL_MAGIC_PTR ((const volatile uint32_t *)0x29880u)
#define PL_CTL_LINK_PTR  ((struct pl_live_link *const volatile *)0x29888u)
#define PL_CTL_MAGIC   0x32454c42u

enum {
    KISS_NOTIFY_HANDLE = 0x19u,
    KISS_CCCD_HANDLE = 0x1Au,
    FEND = 0xC0u,
    FESC = 0xDBu,
    TFEND = 0xDCu,
    TFESC = 0xDDu,
    TX_ON = 0x4000u,
    TONE_NONE = 0xFFFFu,
    MIN_RX = 1800000u,
    MAX_RX = 60000000u,
    TX_WATCHDOG_TICKS = 2000u, /* 20 s safety limit */
    SPEC_CHUNK_BINS = 40u,
    SPEC_MAX_BINS = 240u,
    RING_BUF_MAX = 140u,
    WIRE_MAX = 320u,
    PL_RAM_BYTES = 0x440u
};

enum {
    MODE_IDLE = 0,
    MODE_VFO = 1,
    MODE_SPEC = 2,
    MODE_APRS = 3,
    MODE_CATCH = 4
};

enum {
    CMD_PING = 0x01u,
    CMD_TUNE = 0x02u,
    CMD_SPEC_START = 0x03u,
    CMD_SPEC_STOP = 0x04u,
    CMD_APRS_MODE = 0x05u,
    CMD_CATCH_START = 0x06u,
    CMD_SET_AUDIO = 0x07u,
    CMD_VOICE_PTT = 0x08u,
    RSP_STATUS = 0x81u,
    RSP_SPEC_CHUNK = 0x83u,
    RSP_GPS_NMEA = 0x85u,
    RSP_CATCH_HIT = 0x86u,
    RSP_TX_ACK = 0x88u
};

enum { XPORT_NONE = 0, XPORT_USB = 1, XPORT_BLE = 2 };

struct pl_live_link {
    struct h9_kiss_stream stream;
    struct h9_kiss_frame pending;
    uint32_t queued;
    uint16_t handle, generation;
    uint8_t notify_length, notify_offset, send_stalls;
    uint8_t chunk[20];
    uint8_t tx_wire[511];
};

static const uint8_t preserved_regs[] = {
    0x13, 0x30, 0x31, 0x32, 0x37, 0x38, 0x39, 0x43, 0x47, 0x48, 0x4A, 0x50, 0x51, 0x58, 0x70
};

static const uint16_t ctcss[50] = {
    670, 693, 719, 744, 770, 797, 825, 854, 885, 915, 948, 974, 1000, 1035, 1072, 1109, 1148,
    1188, 1230, 1273, 1318, 1365, 1413, 1462, 1514, 1567, 1598, 1622, 1655, 1679, 1713,
    1738, 1773, 1799, 1835, 1862, 1899, 1928, 1966, 1995, 2035, 2065, 2107, 2181, 2257,
    2291, 2336, 2418, 2503, 2541
};

static const uint16_t dcs[104] = {
    0x023, 0x025, 0x026, 0x031, 0x032, 0x036, 0x043, 0x047, 0x051, 0x053, 0x054, 0x065,
    0x071, 0x072, 0x073, 0x074, 0x114, 0x115, 0x116, 0x122, 0x125, 0x131, 0x132, 0x134,
    0x143, 0x145, 0x152, 0x155, 0x156, 0x162, 0x165, 0x172, 0x174, 0x205, 0x212, 0x223,
    0x225, 0x226, 0x243, 0x244, 0x245, 0x246, 0x251, 0x252, 0x255, 0x261, 0x263, 0x265,
    0x266, 0x271, 0x274, 0x306, 0x311, 0x315, 0x325, 0x331, 0x332, 0x343, 0x346, 0x351,
    0x356, 0x364, 0x365, 0x371, 0x411, 0x412, 0x413, 0x423, 0x431, 0x432, 0x445, 0x446,
    0x452, 0x454, 0x455, 0x462, 0x464, 0x465, 0x466, 0x503, 0x506, 0x516, 0x523, 0x526,
    0x532, 0x546, 0x565, 0x606, 0x612, 0x624, 0x627, 0x631, 0x632, 0x654, 0x662, 0x664,
    0x703, 0x712, 0x723, 0x731, 0x732, 0x734, 0x743, 0x754
};

struct saved_radio {
    uint32_t freq, rx_freq, tx_freq, gpio_out, gpio_dir;
    uint16_t regs[sizeof preserved_regs];
    uint8_t mod, band, spk, bt_spk, skip_reload, shift_mode, talkaround;
};

struct pl_state {
    struct saved_radio saved;
    struct h9_kiss_frame rx_frame;
    uint8_t wire[WIRE_MAX];
    uint8_t ring_buf[RING_BUF_MAX];
    uint8_t spec_hdr[12u + SPEC_CHUNK_BINS];
    char nmea_line[84];
    uint32_t cur_freq, spec_start, spec_step, catch_prev_freq, catch_filter_tick;
    uint32_t status_tick, ui_tick, tx_tick, settle_units;
    uint16_t rx_reg30, spec_total, spec_pos, cur_tone, ring_len, nmea_len;
    uint8_t mode, cur_am, spk_on, tx_on, xport, usb_toggled, spec_am;
    uint8_t catch_band, catch_uhf, ring_esc, rssi_db, noise, dirty;
    uint8_t ui_force;
    uint32_t rx_pkts, tx_pkts, aprs_cnt;
};

_Static_assert(sizeof(struct pl_state) <= PL_RAM_BYTES, "pl_state exceeds shared slot tail");
#define PL_STATE_PTR ((struct pl_state *)(H9_SHARED_TOP - PL_RAM_BYTES))

static uint32_t get_u32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static uint16_t get_u16(const uint8_t *p)
{
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

static void put_u32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24);
}

static void put_u16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8);
}

static int usb_available(void)
{
    return (*(const volatile uint8_t *)0xB864u == 1u) &&
           (*(const volatile uint32_t *)0x11C40u != 0u) &&
           ((*(const volatile uint8_t *)0x1DDA8u & 0x12u) == 0x12u);
}

static int tx_band_allowed(uint32_t f)
{
    return (f >= 14400000u && f <= 14800000u) || (f >= 43000000u && f <= 44000000u);
}

static uint32_t clamp_rx(uint32_t f)
{
    if (f < MIN_RX) return MIN_RX;
    if (f > MAX_RX) return MAX_RX;
    return f;
}

static unsigned read_db(void)
{
    unsigned sum = 0u;
    for (unsigned i = 0u; i < 4u; ++i)
        sum += pl_read_reg(0x67u) & 0x1FFu;
    unsigned db = (sum >> 2) >> 1;
    return db > 255u ? 255u : db;
}

static uint16_t decode_ctcss(unsigned raw)
{
    if (raw & 0x8000u) return TONE_NONE;
    unsigned tone10 = ((raw & 0x1FFFu) * 10000u) / 2064u;
    uint16_t best = TONE_NONE;
    unsigned err = 6u;
    for (unsigned i = 0u; i < sizeof ctcss / sizeof *ctcss; ++i) {
        unsigned d = tone10 > ctcss[i] ? tone10 - ctcss[i] : ctcss[i] - tone10;
        if (d < err) { err = d; best = ctcss[i]; }
    }
    return best;
}

static unsigned dcs_word(unsigned code)
{
    unsigned data = (code & 15u) | ((code >> 1) & 0x78u) | ((code >> 2) & 0x3C0u) | 0x800u;
    unsigned parity = data;
    for (unsigned i = 0u; i < 12u; ++i) {
        parity <<= 1;
        if (parity & 0x1000u) parity ^= 0x8EAu;
    }
    unsigned word = data | (((parity >> 1) & 0x7FFu) << 12);
    return (code & 0x4000u) ? (word ^ 0x7FFFFFu) : word;
}

static uint16_t decode_dcs(unsigned high, unsigned low)
{
    if (high & 0x8000u) return TONE_NONE;
    unsigned orig = ((high & 0x7FFu) << 12) | (low & 0xFFFu);
    if (!orig || orig == 0x7FFFFFu) return TONE_NONE;
    unsigned best = TONE_NONE;
    for (unsigned rev = 0u; rev < 2u; ++rev) {
        unsigned w = rev ? (orig ^ 0x7FFFFFu) : orig;
        for (unsigned rot = 0u; rot < 23u; ++rot) {
            if ((w & 0xE00u) == 0x800u) {
                for (unsigned i = 0u; i < sizeof dcs / sizeof *dcs; ++i) {
                    if (dcs_word(dcs[i]) == w) {
                        unsigned code = dcs[i] | (rev ? 0xC000u : 0x8000u);
                        if (code < best) best = code;
                    }
                }
            }
            w = (w >> 1) | ((w & 1u) << 22);
        }
    }
    return (uint16_t)best;
}

static uint16_t observed_tone(void)
{
    (void)pl_read_reg(0x0Cu);
    unsigned h = pl_read_reg(0x69u);
    uint16_t t = decode_dcs(h, pl_read_reg(0x6Au));
    return (t != TONE_NONE) ? t : decode_ctcss(pl_read_reg(0x68u));
}

static void spin_units(uint32_t n)
{
    for (uint32_t u = 0u; u < n; ++u) {
        for (volatile unsigned i = 0u; i < 64u; ++i) { }
    }
}

static uint32_t calibrate_ms(void)
{
    uint32_t start = PL_TICK;
    for (uint32_t g = 0u; g < 10000u && PL_TICK == start; ++g) spin_units(1u);
    uint32_t t0 = PL_TICK, units = 0u;
    while ((uint32_t)(PL_TICK - t0) < 2u && units < 20000u) {
        spin_units(1u);
        ++units;
    }
    uint32_t per_ms = units / 20u;
    if (per_ms < 20u) per_ms = 20u;
    if (per_ms > 1000u) per_ms = 1000u;
    return per_ms;
}

static unsigned active_xport(struct pl_state *st)
{
    if (*PL_CTL_MAGIC_PTR == PL_CTL_MAGIC) {
        if (usb_available()) {
            if (!pl_usb_kiss_mode(0u)) {
                if (pl_usb_kiss_mode(1u) == 1u) st->usb_toggled = 1u;
            }
            if (pl_usb_kiss_mode(0u)) return XPORT_USB;
        } else if (pl_usb_kiss_mode(0u)) {
            pl_usb_kiss_mode(1u);
        }
        if (PL_BLE_HANDLE && (pl_ble_cccd(KISS_CCCD_HANDLE) & 1u))
            return XPORT_BLE;
    }
    return XPORT_NONE;
}

static unsigned encode_kiss_prefixed(uint8_t *out, unsigned cap, uint8_t cmd,
                                     const uint8_t *prefix, unsigned plen,
                                     const uint8_t *data, unsigned len)
{
    if (cap < 3u) return 0u;
    unsigned w = 0u;
    out[w++] = FEND;
    out[w++] = cmd;
    for (unsigned s = 0u; s < 2u; ++s) {
        const uint8_t *src = s ? data : prefix;
        unsigned slen = s ? len : plen;
        for (unsigned i = 0u; i < slen; ++i) {
            uint8_t b = src[i];
            unsigned need = (b == FEND || b == FESC) ? 2u : 1u;
            if (w + need + 1u > cap) return 0u;
            if (b == FEND) { out[w++] = FESC; out[w++] = TFEND; }
            else if (b == FESC) { out[w++] = FESC; out[w++] = TFESC; }
            else out[w++] = b;
        }
    }
    out[w++] = FEND;
    return w;
}

static unsigned encode_kiss_wire(uint8_t *out, unsigned cap, uint8_t cmd,
                                 const uint8_t *data, unsigned len)
{
    return encode_kiss_prefixed(out, cap, cmd, 0, 0u, data, len);
}

static void tx_kiss_wire(struct pl_state *st, unsigned w)
{
    if (!w || st->xport == XPORT_NONE) return;
    if (st->xport == XPORT_USB) {
        unsigned off = 0u, retries = 0u;
        while (off < w && usb_available() && retries < 24u) {
            unsigned chunk = w - off;
            if (chunk > 64u) chunk = 64u;
            unsigned sent = pl_usb_write(st->wire + off, chunk);
            if (sent) { off += sent; retries = 0u; }
            else { h9_delay(1u); ++retries; }
        }
    } else if (st->xport == XPORT_BLE) {
        unsigned off = 0u;
        while (off < w && PL_BLE_HANDLE && (pl_ble_cccd(KISS_CCCD_HANDLE) & 1u)) {
            unsigned chunk = w - off;
            if (chunk > 20u) chunk = 20u;
            unsigned retries = 0u;
            while (pl_ble_send(KISS_NOTIFY_HANDLE, st->wire + off, chunk) != 0 && retries < 12u) {
                h9_delay(1u);
                ++retries;
            }
            off += chunk;
        }
    }
    ++st->tx_pkts;
    st->dirty = 1u;
}

static void send_kiss_frame(struct pl_state *st, uint8_t cmd, const uint8_t *data, unsigned len)
{
    if (st->xport == XPORT_NONE || len > H9_KISS_MAX_AX25) return;
    tx_kiss_wire(st, encode_kiss_wire(st->wire, sizeof st->wire, cmd, data, len));
}

static void send_hl(struct pl_state *st, uint8_t op, const uint8_t *body, unsigned blen)
{
    if (st->xport == XPORT_NONE || blen + 3u > H9_KISS_MAX_HARDWARE) return;
    uint8_t hdr[3] = { 'H', 'L', op };
    tx_kiss_wire(st, encode_kiss_prefixed(st->wire, sizeof st->wire, H9_KISS_SET_HARDWARE, hdr, 3u, body, blen));
}

static void send_status(struct pl_state *st)
{
    uint8_t p[14];
    p[0] = 1u;
    p[1] = st->mode;
    put_u32(p + 2, st->cur_freq);
    p[6] = st->cur_am;
    p[7] = st->spk_on;
    p[8] = st->rssi_db;
    p[9] = st->noise;
    put_u16(p + 10, st->cur_tone);
    p[12] = st->tx_on;
    p[13] = st->xport;
    send_hl(st, RSP_STATUS, p, sizeof p);
}

static void send_tx_ack(struct pl_state *st, uint8_t ok, uint8_t code)
{
    uint8_t p[2] = { ok, code };
    send_hl(st, RSP_TX_ACK, p, 2u);
}

static void set_audio(struct pl_state *st, unsigned on)
{
    st->spk_on = on ? 1u : 0u;
    if (st->mode == MODE_APRS) {
        pl_write_reg(0x30u, 0xBFF5u);
        pl_speaker(st->spk_on);
        return;
    }
    if (on) {
        pl_write_reg(0x47u, st->cur_am ? 0x6740u : 0x6140u);
        pl_write_reg(0x30u, (unsigned)(st->rx_reg30 | 0x0200u));
        PL_GPIO_DIR &= ~8u;
        PL_GPIO_OUT |= 8u;
        pl_internal_spk(1u);
    } else {
        pl_write_reg(0x30u, st->rx_reg30);
        PL_GPIO_OUT &= ~8u;
        pl_internal_spk(0u);
    }
}

static void tune_vfo(struct pl_state *st, uint32_t freq, unsigned am, unsigned spk)
{
    freq = clamp_rx(freq);
    st->cur_freq = freq;
    st->cur_am = am ? 1u : 0u;
    if (PL_RF_ASLEEP) pl_wake();
    PL_MOD = st->cur_am;
    PL_FREQ = freq;
    PL_RX_FREQ = freq;
    PL_TX_FREQ = freq;
    PL_BAND = (uint8_t)(freq > 29999999u);
    pl_retune();
    pl_filter(freq);
    st->rx_reg30 = (uint16_t)(pl_read_reg(0x30u) & ~0x0200u);
    set_audio(st, spk);
}

static void tune_aprs(struct pl_state *st, uint32_t freq, unsigned spk)
{
    tune_vfo(st, freq, 0u, 0u);
    pl_af_select(1u);
    pl_write_reg(0x30u, 0xBFF5u);
    st->rx_reg30 = 0xBFF5u;
    set_audio(st, spk);
}

static void tune_spec_raw(struct pl_state *st, uint32_t freq)
{
    int16_t trim = (freq > 29999999u) ? PL_TRIM_UHF : PL_TRIM_VHF;
    int64_t adj = (int64_t)freq + (int32_t)(trim / 10);
    if (adj < (int64_t)MIN_RX) adj = MIN_RX;
    if (adj > (int64_t)MAX_RX) adj = MAX_RX;
    uint32_t f = (uint32_t)adj;
    pl_write_reg(0x38u, (unsigned)(f & 0xFFFFu));
    pl_write_reg(0x39u, (unsigned)((f >> 16) & 0xFFFFu));
    pl_write_reg(0x30u, 0u);
    pl_write_reg(0x30u, st->rx_reg30);
    spin_units(st->settle_units);
}

static void stop_ptt_if_active(struct pl_state *st)
{
    if (!st->tx_on) return;
    pl_ptt_release(0u);
    st->tx_on = 0u;
    h9_led(0u);
    tune_vfo(st, st->cur_freq, st->cur_am, st->spk_on);
    send_tx_ack(st, 1u, 3u);
    st->dirty = 1u;
}

static void start_catch(struct pl_state *st, unsigned band)
{
    stop_ptt_if_active(st);
    set_audio(st, 0u);
    st->mode = MODE_CATCH;
    st->catch_band = (uint8_t)(band <= 2u ? band : 0u);
    st->catch_uhf = (st->catch_band == 2u) ? 1u : 0u;
    st->catch_prev_freq = 0u;
    st->catch_filter_tick = PL_TICK;
    pl_write_reg(0x70u, 0u);
    pl_write_reg(0x58u, 0u);
    pl_filter(st->catch_uhf ? 43500000u : 14500000u);
    pl_write_reg(0x32u, 0x0245u);
    st->dirty = 1u;
}

static void capture_radio(struct saved_radio *s)
{
    s->freq = PL_FREQ;
    s->rx_freq = PL_RX_FREQ;
    s->tx_freq = PL_TX_FREQ;
    s->mod = PL_MOD;
    s->band = PL_BAND;
    s->spk = PL_SPK_STATE & 1u;
    s->bt_spk = PL_BT_SPK;
    s->skip_reload = PL_SKIP_RELOAD;
    s->shift_mode = PL_SHIFT_MODE;
    s->talkaround = PL_TALKAROUND;
    s->gpio_out = PL_GPIO_OUT & 8u;
    s->gpio_dir = PL_GPIO_DIR & 8u;
    for (unsigned i = 0u; i < sizeof preserved_regs; ++i)
        s->regs[i] = (uint16_t)pl_read_reg(preserved_regs[i]);
}

static void restore_radio(const struct saved_radio *s)
{
    pl_speaker(0u);
    pl_write_reg(0x30u, 0xBDF5u);
    while (pl_read_reg(0x30u) & TX_ON) h9_delay(10u);
    PL_SKIP_RELOAD = s->skip_reload;
    PL_SHIFT_MODE = s->shift_mode;
    PL_TALKAROUND = s->talkaround;
    PL_MOD = s->mod;
    PL_FREQ = s->freq;
    PL_RX_FREQ = s->rx_freq;
    PL_TX_FREQ = s->tx_freq;
    PL_BAND = s->band;
    pl_retune();
    pl_filter(s->rx_freq);
    for (unsigned i = 0u; i < sizeof preserved_regs; ++i)
        pl_write_reg(preserved_regs[i], s->regs[i]);
    pl_internal_spk(s->bt_spk);
    pl_speaker(s->spk);
    PL_GPIO_OUT = (PL_GPIO_OUT & ~8u) | s->gpio_out;
    PL_GPIO_DIR = (PL_GPIO_DIR & ~8u) | s->gpio_dir;
}

static void poll_hub_ring(struct pl_state *st)
{
    unsigned w = PL_RING_WRITE & PL_RING_MASK;
    unsigned r = PL_RING_READ & PL_RING_MASK;
    while (r != w) {
        uint8_t b = PL_RING[r];
        r = (r + 1u) & PL_RING_MASK;
        if (b == FEND) {
            if (st->ring_len > 1u) {
                uint8_t cmd = st->ring_buf[0];
                if (cmd == 0x00u && st->ring_len - 1u >= H9_KISS_MIN_AX25) {
                    send_kiss_frame(st, H9_KISS_DATA, st->ring_buf + 1u, st->ring_len - 1u);
                    ++st->aprs_cnt;
                } else if (cmd == 0x10u) {
                    for (unsigned i = 1u; i < st->ring_len; ++i) {
                        char c = (char)st->ring_buf[i];
                        if (c == '$') st->nmea_len = 0u;
                        if (c == '\r' || c == '\n') {
                            if (st->nmea_len >= 12u) {
                                send_hl(st, RSP_GPS_NMEA, (const uint8_t *)st->nmea_line, st->nmea_len);
                            }
                            st->nmea_len = 0u;
                        } else if (st->nmea_len < sizeof st->nmea_line - 1u) {
                            st->nmea_line[st->nmea_len++] = c;
                        }
                    }
                }
            }
            st->ring_len = 0u;
            st->ring_esc = 0u;
        } else if (st->ring_esc) {
            b = (b == TFEND) ? FEND : (b == TFESC) ? FESC : b;
            st->ring_esc = 0u;
            if (st->ring_len < RING_BUF_MAX) st->ring_buf[st->ring_len++] = b;
        } else if (b == FESC) {
            st->ring_esc = 1u;
        } else {
            if (st->ring_len < RING_BUF_MAX) st->ring_buf[st->ring_len++] = b;
        }
    }
    PL_RING_READ = (uint16_t)r;
}

static int pop_kiss_in(struct pl_state *st)
{
    if (*PL_CTL_MAGIC_PTR != PL_CTL_MAGIC) return 0;
    int got = 0;
    pl_lock();
    struct pl_live_link *link = *PL_CTL_LINK_PTR;
    if (link && link->stream.incoming.count > 0u) {
        struct h9_kiss_queue *q = &link->stream.incoming;
        st->rx_frame = q->slot[q->head];
        q->head = (uint8_t)((q->head + 1u) % H9_KISS_SLOTS);
        --q->count;
        got = 1;
    }
    pl_unlock();
    if (got) {
        ++st->rx_pkts;
        st->dirty = 1u;
    }
    return got;
}

static void handle_command(struct pl_state *st)
{
    const struct h9_kiss_frame *f = &st->rx_frame;
    if (f->command == H9_KISS_DATA) {
        stop_ptt_if_active(st);
        if (f->length < H9_KISS_MIN_AX25 || !tx_band_allowed(st->cur_freq)) {
            send_tx_ack(st, 0u, 1u);
            return;
        }
        unsigned klen = encode_kiss_wire(st->wire, H9_KISS_MODEM_BURST, 0x00u, f->payload, f->length);
        if (!klen) {
            send_tx_ack(st, 0u, 4u);
            return;
        }
        uint8_t p_skip = PL_SKIP_RELOAD, p_shift = PL_SHIFT_MODE, p_talk = PL_TALKAROUND;
        uint32_t ftx = st->cur_freq;
        set_audio(st, 0u);
        PL_SKIP_RELOAD = 1u;
        PL_SHIFT_MODE = 0u;
        PL_TALKAROUND = 0u;
        PL_MOD = 0u;
        PL_BAND = (uint8_t)(ftx > 29999999u);
        PL_RX_FREQ = ftx;
        PL_TX_FREQ = ftx;
        h9_led(1u);
        pl_kiss_tx(st->wire, klen);
        h9_led(0u);
        PL_SKIP_RELOAD = p_skip;
        PL_SHIFT_MODE = p_shift;
        PL_TALKAROUND = p_talk;
        if (st->mode == MODE_APRS) tune_aprs(st, ftx, st->spk_on);
        else tune_vfo(st, ftx, st->cur_am, st->spk_on);
        send_tx_ack(st, 1u, 0u);
        return;
    }

    if (f->command != H9_KISS_SET_HARDWARE || f->length < 3u ||
        f->payload[0] != 'H' || f->payload[1] != 'L')
        return;

    uint8_t op = f->payload[2];
    const uint8_t *b = f->payload + 3u;
    unsigned blen = f->length - 3u;

    if (op == CMD_PING) {
        send_status(st);
    } else if (op == CMD_TUNE && blen >= 6u) {
        stop_ptt_if_active(st);
        st->mode = MODE_VFO;
        tune_vfo(st, get_u32(b), b[4], b[5]);
        send_status(st);
    } else if (op == CMD_SPEC_START && blen >= 11u) {
        stop_ptt_if_active(st);
        set_audio(st, 0u);
        st->spec_start = clamp_rx(get_u32(b));
        st->spec_step = get_u32(b + 4u);
        if (st->spec_step < 100u) st->spec_step = 100u;
        uint16_t bins = get_u16(b + 8u);
        if (bins < 10u) bins = 10u;
        if (bins > SPEC_MAX_BINS) bins = SPEC_MAX_BINS;
        st->spec_total = bins;
        st->spec_am = b[10] ? 1u : 0u;
        st->spec_pos = 0u;
        st->mode = MODE_SPEC;
        tune_vfo(st, st->spec_start, st->spec_am, 0u);
        st->dirty = 1u;
    } else if (op == CMD_SPEC_STOP) {
        if (st->mode == MODE_SPEC || st->mode == MODE_CATCH) {
            st->mode = MODE_VFO;
            tune_vfo(st, st->cur_freq, st->cur_am, st->spk_on);
            send_status(st);
        }
    } else if (op == CMD_APRS_MODE && blen >= 5u) {
        stop_ptt_if_active(st);
        st->mode = MODE_APRS;
        tune_aprs(st, get_u32(b), b[4]);
        send_status(st);
    } else if (op == CMD_CATCH_START && blen >= 1u) {
        start_catch(st, b[0]);
        send_status(st);
    } else if (op == CMD_SET_AUDIO && blen >= 1u) {
        set_audio(st, b[0]);
        send_status(st);
    } else if (op == CMD_VOICE_PTT && blen >= 5u) {
        uint8_t on = b[0];
        uint32_t f10 = get_u32(b + 1u);
        if (!f10) f10 = st->cur_freq;
        if (on) {
            if (!tx_band_allowed(f10)) {
                send_tx_ack(st, 0u, 1u);
                return;
            }
            if (!st->tx_on) {
                st->mode = MODE_VFO;
                tune_vfo(st, f10, 0u, 0u);
                pl_ptt_press();
                st->tx_on = 1u;
                st->tx_tick = PL_TICK;
                h9_led(1u);
            }
            send_tx_ack(st, 1u, 2u);
        } else {
            stop_ptt_if_active(st);
        }
        st->dirty = 1u;
    }
}

static char *p_str(char *o, const char *s)
{
    while (*s) *o++ = *s++;
    *o = 0;
    return o;
}

static char *p_num(char *o, unsigned v, unsigned w)
{
    char rev[10];
    unsigned n = 0u;
    do { rev[n++] = (char)('0' + (v % 10u)); v /= 10u; } while (v);
    while (n < w) rev[n++] = '0';
    while (n) *o++ = rev[--n];
    *o = 0;
    return o;
}

static char *p_pad(char *buf, char *end, unsigned width)
{
    while ((unsigned)(end - buf) < width) *end++ = ' ';
    *end = 0;
    return end;
}

static void draw_chrome(void)
{
    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title("PHONE LINK");
    gfx_fill(0u, 16u, H9_WIDTH, 1u, UI_RULE);
    gfx_text(UI_LEFT, 74u, "CONTROL FROM PHONE APP", 26u, 1u, UI_DIM, UI_BG);
    gfx_text(UI_LEFT, 86u, "USB-C OTG OR BLE KISS", 26u, 1u, UI_DIM, UI_BG);
    ui_footer("BACK:EXIT TO RADIO        ");
}

static void draw_ui(const struct pl_state *st)
{
    static const char *const MNAMES[5] = { "IDLE ", "VFO  ", "SPEC ", "APRS ", "CATCH" };
    char buf[30], *p;

    const char *xs = st->xport == XPORT_USB ? "USB OK  " : st->xport == XPORT_BLE ? "BLE OK  " : "WAIT LNK";
    uint16_t xc = st->xport ? UI_OK : UI_ACCENT;
    gfx_text(108u, UI_TITLE_Y, xs, 8u, 1u, xc, UI_BG);

    p = p_num(buf, (unsigned)(st->cur_freq / 100000u), 3u);
    *p++ = '.';
    p = p_num(p, (unsigned)(st->cur_freq % 100000u), 5u);
    *p = 0;
    gfx_text(UI_LEFT, 22u, buf, 9u, 2u, st->tx_on ? UI_DANGER : UI_TEXT, UI_BG);
    gfx_text(118u, 22u, st->tx_on ? "TX   " : MNAMES[st->mode % 5u], 5u, 1u,
             st->tx_on ? UI_DANGER : UI_HINT, UI_BG);
    gfx_text(118u, 31u, st->cur_am ? "AM   " : "FM   ", 5u, 1u, UI_DIM, UI_BG);

    p = p_str(buf, "RX:"); p = p_num(p, st->rx_pkts, 1u);
    p = p_str(p, " TX:"); p = p_num(p, st->tx_pkts, 1u);
    p_pad(buf, p, 24u);
    gfx_text(UI_LEFT, 46u, buf, 24u, 1u, UI_OK, UI_BG);

    p = p_str(buf, "APRS:"); p = p_num(p, st->aprs_cnt, 1u);
    p = p_str(p, " SPK:"); p = p_str(p, st->spk_on ? "ON " : "OFF");
    p_pad(buf, p, 24u);
    gfx_text(UI_LEFT, 58u, buf, 24u, 1u, UI_TEXT, UI_BG);
}

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)api; (void)self;
    if (pl_read_reg(0x30u) & TX_ON) return 0u;

    struct pl_state *st = PL_STATE_PTR;
    memset(st, 0, sizeof *st);
    capture_radio(&st->saved);
    st->cur_freq = clamp_rx(st->saved.freq);
    st->cur_am = st->saved.mod ? 1u : 0u;
    st->cur_tone = TONE_NONE;
    st->mode = MODE_VFO;
    st->settle_units = calibrate_ms() * 3u;
    tune_vfo(st, st->cur_freq, st->cur_am, 0u);
    st->xport = (uint8_t)active_xport(st);

    draw_chrome();
    draw_ui(st);
    st->ui_tick = PL_TICK;
    gfx_wait_release();

    for (;;) {
        if (h9_key() == H9_KEY_BACK) break;

        unsigned nx = active_xport(st);
        if (nx != st->xport) {
            if (nx == XPORT_NONE) stop_ptt_if_active(st);
            st->xport = (uint8_t)nx;
            if (nx != XPORT_NONE) send_status(st);
            st->dirty = 1u;
            st->ui_force = 1u;
        }

        if (st->tx_on && (uint32_t)(PL_TICK - st->tx_tick) >= TX_WATCHDOG_TICKS) {
            stop_ptt_if_active(st);
            st->ui_force = 1u;
        }

        while (pop_kiss_in(st)) {
            handle_command(st);
            st->ui_force = 1u;
        }

        poll_hub_ring(st);

        if (st->mode == MODE_SPEC && !st->tx_on && st->xport != XPORT_NONE) {
            unsigned batch = st->spec_total - st->spec_pos;
            if (batch > SPEC_CHUNK_BINS) batch = SPEC_CHUNK_BINS;
            for (unsigned i = 0u; i < batch; ++i) {
                uint32_t f = st->spec_start + (uint32_t)(st->spec_pos + i) * st->spec_step;
                tune_spec_raw(st, f);
                st->spec_hdr[12u + i] = (uint8_t)read_db();
            }
            put_u16(st->spec_hdr, st->spec_pos);
            put_u16(st->spec_hdr + 2u, st->spec_total);
            put_u32(st->spec_hdr + 4u, st->spec_start);
            put_u32(st->spec_hdr + 8u, st->spec_step);
            send_hl(st, RSP_SPEC_CHUNK, st->spec_hdr, 12u + batch);
            st->spec_pos = (uint16_t)(st->spec_pos + batch);
            if (st->spec_pos >= st->spec_total) st->spec_pos = 0u;
        } else if (st->mode == MODE_CATCH && !st->tx_on) {
            unsigned up = pl_read_reg(0x0Du);
            if (!(up & 0x8000u)) {
                uint32_t cand = ((up & 0x07FFu) << 16) | (pl_read_reg(0x0Eu) & 0xFFFFu);
                pl_write_reg(0x32u, 0x0244u);
                unsigned ok = (cand >= MIN_RX && cand <= MAX_RX);
                if (ok && st->catch_band == 1u && cand > 29999999u) ok = 0u;
                if (ok && st->catch_band == 2u && cand <= 29999999u) ok = 0u;
                if (ok) {
                    uint32_t d = cand > st->catch_prev_freq ? cand - st->catch_prev_freq : st->catch_prev_freq - cand;
                    if (st->catch_prev_freq && d <= 10u) {
                        tune_vfo(st, cand, 0u, 0u);
                        h9_delay(3u);
                        unsigned db = read_db();
                        uint16_t t = observed_tone();
                        uint8_t hit[7];
                        put_u32(hit, cand);
                        put_u16(hit + 4u, t);
                        hit[6] = (uint8_t)db;
                        send_hl(st, RSP_CATCH_HIT, hit, 7u);
                        st->catch_prev_freq = 0u;
                        st->dirty = 1u;
                        st->ui_force = 1u;
                    } else {
                        st->catch_prev_freq = cand;
                    }
                } else {
                    st->catch_prev_freq = 0u;
                }
                pl_write_reg(0x32u, 0x0245u);
            }
            if (st->catch_band == 0u && (uint32_t)(PL_TICK - st->catch_filter_tick) >= 120u) {
                st->catch_uhf ^= 1u;
                st->catch_filter_tick = PL_TICK;
                pl_filter(st->catch_uhf ? 43500000u : 14500000u);
            }
            h9_delay(2u);
        } else {
            h9_delay(2u);
        }

        if ((uint32_t)(PL_TICK - st->status_tick) >= 25u) {
            st->status_tick = PL_TICK;
            if (st->mode != MODE_SPEC && st->mode != MODE_CATCH) {
                st->rssi_db = (uint8_t)read_db();
                st->noise = (uint8_t)(pl_read_reg(0x65u) & 0x7Fu);
                st->cur_tone = (!st->cur_am && st->mode == MODE_VFO && st->rssi_db >= 40u) ? observed_tone() : TONE_NONE;
            }
            if (st->xport != XPORT_NONE) send_status(st);
        }

        if (st->ui_force || (st->dirty && (uint32_t)(PL_TICK - st->ui_tick) >= 40u)) {
            st->ui_tick = PL_TICK;
            st->dirty = 0u;
            st->ui_force = 0u;
            draw_ui(st);
        }
    }

    stop_ptt_if_active(st);
    if (st->usb_toggled && *PL_CTL_MAGIC_PTR == PL_CTL_MAGIC && pl_usb_kiss_mode(0u))
        pl_usb_kiss_mode(1u);
    restore_radio(&st->saved);
    gfx_wait_release();
    return 0u;
}
