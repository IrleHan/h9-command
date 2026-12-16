/* VFO EDIT: Persistent & live editor for TD-H9 VFO A / VFO B.
 * Allows changing Modulation (FM/AM), Frequency, Bandwidth, TX Power, Shift,
 * Offset, RX/TX CTCSS-DCS Tones, and Busy Lock, then writes + verifies
 * Partition 4 (0x1950/0x1960 & 0x0CB0/0x0CB4) and reloads live RF state.
 * Linked at 0x29F00 using API 5 helpers; zero .data/.bss, <= 8160 B. */
#include <stdint.h>
#include "app_theme.h"
#include "h9mod.h"
#include "key_ramp.h"

void *memcpy(void *dst, const void *src, unsigned n);
void *memset(void *dst, int value, unsigned n);

int ve_part_read(unsigned partition, unsigned offset, void *dst, unsigned length);
int ve_part_write(unsigned partition, unsigned offset, const void *src, unsigned length);
int ve_reload_native(void);
void ve_retune(void);

#define VE_TICK        (*(const volatile uint32_t *)0x1D8B0u)
#define VE_READY_SIG   (*(const volatile uint16_t *)0x12234u)
#define VE_ACTIVE_SIDE ((*(const volatile uint8_t *)0x11B50u) >> 7)
#define VE_DUAL_WATCH  (*(volatile uint8_t *)0x12BA7u)
#define VE_RF_BUSY     ((*(const volatile uint8_t *)0x11D28u) || (*(const volatile uint8_t *)0x11B01u))

enum {
    MIN_RX = 1800000u,
    MAX_RX = 60000000u,
    KEY_HASH = 20u,
    ROW_COUNT = 11u,
    VISIBLE_ROWS = 6u,
    TONE_NONE = 0xFFFFu,
    TONE_COUNT = 259u /* 0=OFF, 1..50=CTCSS, 51..154=DCS-N, 155..258=DCS-R */
};

enum {
    R_SIDE = 0, R_FREQ, R_MOD, R_WIDTH, R_POWER, R_SHIFT, R_OFFSET,
    R_RX_TONE, R_TX_TONE, R_BCL, R_SAVE
};

static const uint8_t ctcss_d[50] = {
    0, 23, 26, 25, 26, 27, 28, 29, 31, 30, 33, 26, 26, 35, 37, 37, 39,
    40, 42, 43, 45, 47, 48, 49, 52, 53, 31, 24, 33, 24, 34,
    25, 35, 26, 36, 27, 37, 29, 38, 29, 40, 30, 42, 74, 76,
    34, 45, 82, 85, 38
};

static const uint8_t dcs_d[104] = {
    0, 2, 1, 11, 1, 4, 13, 4, 10, 2, 1, 17, 12, 1, 1, 1, 160, 1, 1, 12,
    3, 12, 1, 2, 15, 2, 13, 3, 1, 12, 3, 13, 2, 145, 13, 17, 2, 1, 29, 1,
    1, 1, 11, 1, 3, 12, 2, 2, 1, 11, 3, 146, 11, 4, 16, 12, 1, 17, 3, 11,
    5, 14, 1, 12, 160, 1, 1, 16, 14, 1, 19, 1, 12, 2, 1, 13, 2, 1, 1, 157,
    3, 16, 13, 3, 12, 20, 31, 161, 12, 18, 3, 10, 1, 34, 14, 2, 159, 15, 17, 14,
    1, 2, 15, 17
};

struct vfo_cfg {
    uint8_t side;
    uint8_t raw[16];
    uint8_t off_raw[4];
    uint32_t freq;
    uint32_t offset;
    uint16_t rx_tone;
    uint16_t tx_tone;
    uint8_t mod;
    uint8_t width;
    uint8_t power;
    uint8_t shift;
    uint8_t bcl;
};

static uint32_t bcd_get(const uint8_t *b)
{
    uint32_t v = 0u, p = 1u;
    for (unsigned i = 0u; i < 4u; ++i) {
        unsigned lo = b[i] & 0x0Fu, hi = b[i] >> 4;
        if (lo > 9u || hi > 9u) return ~0u;
        v += (lo + 10u * hi) * p;
        p *= 100u;
    }
    return v;
}

static void bcd_put(uint8_t *b, uint32_t v)
{
    for (unsigned i = 0u; i < 4u; ++i) {
        unsigned pair = v % 100u;
        b[i] = (uint8_t)((pair % 10u) | ((pair / 10u) << 4));
        v /= 100u;
    }
}

static uint16_t tone_by_index(unsigned idx)
{
    if (idx == 0u || idx >= TONE_COUNT) return TONE_NONE;
    if (idx <= 50u) {
        unsigned t = 670u;
        for (unsigned i = 0u; i < idx; ++i) t += ctcss_d[i];
        return (uint16_t)(((t / 1000u) << 12) | (((t / 100u) % 10u) << 8) | (((t / 10u) % 10u) << 4) | (t % 10u));
    }
    unsigned di = idx - 51u;
    unsigned rev = di >= 104u;
    if (rev) di -= 104u;
    unsigned c = 0x023u;
    for (unsigned i = 0u; i < di; ++i) c += dcs_d[i + 1u];
    return (uint16_t)(c | (rev ? 0xC000u : 0x8000u));
}

static unsigned index_of_tone(uint16_t t)
{
    if (!t || t == TONE_NONE) return 0u;
    for (unsigned i = 1u; i < TONE_COUNT; ++i) {
        if (tone_by_index(i) == t) return i;
    }
    return 0u;
}

static char *p_str(char *o, const char *s)
{
    while (*s) *o++ = *s++;
    *o = 0;
    return o;
}

static char *p_num(char *o, uint32_t v, unsigned w)
{
    char t[10];
    unsigned n = 0u;
    do { t[n++] = (char)('0' + (v % 10u)); v /= 10u; } while (v && n < 10u);
    while (n < w) t[n++] = '0';
    while (n) *o++ = t[--n];
    *o = 0;
    return o;
}

static char *p_freq(char *o, uint32_t f10)
{
    o = p_num(o, f10 / 100000u, 3u);
    *o++ = '.';
    return p_num(o, f10 % 100000u, 5u);
}

static void fmt_tone(char *o, uint16_t t)
{
    if (!t || t == TONE_NONE) { p_str(o, "OFF"); return; }
    if (t & 0x8000u) {
        *o++ = 'D';
        *o++ = (char)('0' + ((t >> 8) & 7u));
        *o++ = (char)('0' + ((t >> 4) & 7u));
        *o++ = (char)('0' + (t & 7u));
        *o++ = (t & 0x4000u) ? 'I' : 'N';
        *o = 0;
        return;
    }
    unsigned d3 = (t >> 12) & 0xFu, d2 = (t >> 8) & 0xFu, d1 = (t >> 4) & 0xFu, d0 = t & 0xFu;
    if (d3) *o++ = (char)('0' + d3);
    *o++ = (char)('0' + d2);
    *o++ = (char)('0' + d1);
    *o++ = '.';
    *o++ = (char)('0' + d0);
    *o = 0;
}

static uint16_t get_u16(const uint8_t *p)
{
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

static void put_u16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
}

static int load_vfo(struct vfo_cfg *v, unsigned side)
{
    v->side = (uint8_t)(side & 1u);
    unsigned rec_off = v->side ? 0x1960u : 0x1950u;
    unsigned off_off = v->side ? 0x0CB4u : 0x0CB0u;
    if (ve_part_read(4u, rec_off, v->raw, 16u) || ve_part_read(4u, off_off, v->off_raw, 4u))
        return 1;
    uint32_t f = bcd_get(v->raw);
    if (f < MIN_RX || f > MAX_RX) f = 14480000u;
    v->freq = f;
    uint32_t o = bcd_get(v->off_raw);
    v->offset = (o <= MAX_RX) ? o : 60000u;
    v->rx_tone = get_u16(v->raw + 8u);
    if (!v->rx_tone) v->rx_tone = TONE_NONE;
    v->tx_tone = get_u16(v->raw + 10u);
    if (!v->tx_tone) v->tx_tone = TONE_NONE;
    v->bcl = (v->raw[13] >> 2) & 1u;
    v->shift = v->raw[14] & 3u;
    if (v->shift > 2u) v->shift = 0u;
    v->width = (v->raw[14] >> 3) & 1u;
    v->power = (v->raw[14] >> 4) & 3u;
    if (v->power > 2u) v->power = 0u;
    v->mod = v->raw[15] & 1u;
    return 0;
}

static uint32_t calc_tx_freq(const struct vfo_cfg *v)
{
    uint32_t tx = v->freq;
    if (v->shift == 1u && v->freq >= MIN_RX + v->offset) tx = v->freq - v->offset;
    else if (v->shift == 2u && v->offset <= MAX_RX && v->freq + v->offset <= MAX_RX) tx = v->freq + v->offset;
    return tx;
}

static int save_vfo(struct vfo_cfg *v)
{
    if (VE_READY_SIG != 0x5AA5u || VE_RF_BUSY) return 2;
    uint32_t tx = calc_tx_freq(v);

    bcd_put(v->raw, v->freq);
    bcd_put(v->raw + 4u, tx);
    put_u16(v->raw + 8u, v->rx_tone);
    put_u16(v->raw + 10u, v->tx_tone);
    v->raw[13] = (uint8_t)((v->raw[13] & ~4u) | (v->bcl ? 4u : 0u));
    v->raw[14] = (uint8_t)((v->raw[14] & ~0x3Bu) | (v->shift & 3u) | ((v->width & 1u) << 3) | ((v->power & 3u) << 4));
    v->raw[15] = (uint8_t)((v->raw[15] & ~1u) | (v->mod & 1u));
    bcd_put(v->off_raw, v->offset);

    unsigned rec_off = v->side ? 0x1960u : 0x1950u;
    unsigned off_off = v->side ? 0x0CB4u : 0x0CB0u;
    uint8_t chk16[16], chk4[4];
    if (ve_part_write(4u, rec_off, v->raw, 16u) || ve_part_write(4u, off_off, v->off_raw, 4u))
        return 1;
    if (ve_part_read(4u, rec_off, chk16, 16u) || ve_part_read(4u, off_off, chk4, 4u))
        return 1;
    for (unsigned i = 0u; i < 16u; ++i) if (chk16[i] != v->raw[i]) return 3;
    for (unsigned i = 0u; i < 4u; ++i) if (chk4[i] != v->off_raw[i]) return 3;

    uint8_t cfg0 = 0u;
    if (!ve_part_read(4u, 0x0CA3u, &cfg0, 1u)) {
        ve_reload_native();
        uint8_t dw = (cfg0 >> 2) & 1u;
        if (VE_DUAL_WATCH != dw) {
            VE_DUAL_WATCH = dw;
            ve_retune();
        }
    } else {
        ve_retune();
    }
    return 0;
}

static unsigned next_key(struct h9_key_ramp *inp)
{
    for (;;) {
        h9_delay(2u);
        unsigned k = h9_key_ramp(inp, h9_key(), VE_TICK, 1u);
        if (k != H9_KEY_NONE) return k;
    }
}

static void draw_row(unsigned idx, unsigned y, unsigned active, const struct vfo_cfg *v)
{
    static const char *const labels[ROW_COUNT] = {
        "SIDE", "FREQ", "MODULATION", "BANDWIDTH", "TX POWER",
        "SHIFT", "OFFSET", "RX TONE", "TX TONE", "BUSY LOCK", "SAVE & APPLY"
    };
    static const char *const pwr_s[3] = { "LOW", "MID", "HIGH" };
    static const char *const sh_s[3] = { "OFF", "MINUS", "PLUS" };
    char val[16];
    val[0] = 0;
    if (idx == R_SIDE) p_str(val, v->side ? "VFO B" : "VFO A");
    else if (idx == R_FREQ) p_freq(val, v->freq);
    else if (idx == R_MOD) p_str(val, v->mod ? "AM" : "FM");
    else if (idx == R_WIDTH) p_str(val, v->width ? "NARROW" : "WIDE");
    else if (idx == R_POWER) p_str(val, pwr_s[v->power % 3u]);
    else if (idx == R_SHIFT) p_str(val, sh_s[v->shift % 3u]);
    else if (idx == R_OFFSET) p_freq(val, v->offset);
    else if (idx == R_RX_TONE) fmt_tone(val, v->rx_tone);
    else if (idx == R_TX_TONE) fmt_tone(val, v->tx_tone);
    else if (idx == R_BCL) p_str(val, v->bcl ? "ON" : "OFF");
    else p_str(val, "[RUN]");

    uint16_t bg = active ? UI_ACCENT : UI_BG;
    uint16_t fg = active ? UI_BG : UI_TEXT;
    uint16_t vfg = active ? UI_BG : (idx == R_MOD && v->mod ? UI_ACCENT : UI_HINT);
    gfx_fill(0u, y, H9_WIDTH, 14u, bg);
    gfx_text(UI_LEFT, y + 3u, labels[idx], 13u, 1u, fg, bg);
    unsigned vlen = 0u;
    while (val[vlen]) ++vlen;
    unsigned vx = 157u - vlen * 6u;
    gfx_text(vx, y + 3u, val, vlen, 1u, vfg, bg);
}

static uint32_t edit_mhz(struct h9_key_ramp *inp, const char *title, uint32_t cur, uint32_t minv, uint32_t maxv)
{
    uint32_t val = cur;
    unsigned digits = 0u;
    char buf[16];
    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title(title);
    gfx_text(UI_LEFT, 74u, "EX: 1455=145.500 MHZ", 20u, 1u, UI_DIM, UI_BG);
    ui_footer("0-9 UP/DN MENU:OK BACK");
    for (;;) {
        gfx_fill(0u, 44u, H9_WIDTH, 22u, UI_BG);
        if (digits && digits < 8u) p_num(buf, val, digits);
        else p_freq(buf, val);
        gfx_text(UI_LEFT, 48u, buf, 13u, 2u, UI_ACCENT, UI_BG);
        unsigned k = next_key(inp);
        if (k == H9_KEY_BACK) return cur;
        if (digits && digits < 8u && (k == H9_KEY_MENU || k == H9_KEY_UP || k == H9_KEY_DOWN)) {
            while (digits < 8u) { val *= 10u; ++digits; }
            if (val < minv) val = minv;
            if (val > maxv) val = maxv;
        }
        if (k == H9_KEY_MENU) {
            if (val >= minv && val <= maxv) return val;
            gfx_text(UI_LEFT, 90u, "OUT OF RANGE", 12u, 1u, UI_DANGER, UI_BG);
        } else if (k >= 2u && k <= 11u) {
            if (digits >= 8u) { digits = 0u; val = 0u; }
            val = (digits++ ? val * 10u : 0u) + (k - 2u);
        } else if (k == H9_KEY_UP && val + 1250u <= maxv) {
            val += 1250u; digits = 0u;
        } else if (k == H9_KEY_DOWN && val >= minv + 1250u) {
            val -= 1250u; digits = 0u;
        }
    }
}

static uint32_t edit_offset(struct h9_key_ramp *inp, uint32_t cur)
{
    static const uint32_t presets[5] = { 0u, 60000u, 160000u, 500000u, 760000u };
    uint32_t val = cur;
    char buf[16];
    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title("TX OFFSET (MHZ)");
    gfx_text(UI_LEFT, 74u, "1:0.0   2:0.6   3:1.6", 21u, 1u, UI_DIM, UI_BG);
    gfx_text(UI_LEFT, 86u, "4:5.0   5:7.6   0:CUSTOM", 24u, 1u, UI_DIM, UI_BG);
    ui_footer("UP/DN:50K MENU:OK BACK");
    for (;;) {
        p_freq(buf, val);
        gfx_fill(0u, 40u, H9_WIDTH, 22u, UI_BG);
        gfx_text(UI_LEFT, 44u, buf, 13u, 2u, UI_ACCENT, UI_BG);
        unsigned k = next_key(inp);
        if (k == H9_KEY_BACK) return cur;
        if (k == H9_KEY_MENU) return val;
        if (k == 2u /* H9_KEY_0 */) return edit_mhz(inp, "TX OFFSET (MHZ)", val, 0u, MAX_RX);
        if (k >= 3u && k <= 7u /* H9_KEY_1..5 */) val = presets[k - 3u];
        else if (k == H9_KEY_UP && val + 5000u <= MAX_RX) val += 5000u;
        else if (k == H9_KEY_DOWN && val >= 5000u) val -= 5000u;
    }
}

static uint16_t edit_tone(struct h9_key_ramp *inp, const char *title, uint16_t cur, uint16_t copy_src)
{
    unsigned idx = index_of_tone(cur);
    char buf[16];
    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title(title);
    gfx_text(UI_LEFT, 82u, "1:OFF 2:CTC 3:DCSN 4:DCSR", 26u, 1u, UI_DIM, UI_BG);
    gfx_text(UI_LEFT, 94u, "5:COPY RX->TX", 13u, 1u, UI_DIM, UI_BG);
    ui_footer("UP/DN  MENU:OK  BACK");
    for (;;) {
        uint16_t t = tone_by_index(idx);
        fmt_tone(buf, t);
        gfx_fill(0u, 44u, H9_WIDTH, 22u, UI_BG);
        gfx_text(UI_LEFT, 48u, buf, 12u, 2u, UI_ACCENT, UI_BG);
        unsigned k = next_key(inp);
        if (k == H9_KEY_BACK) return cur;
        if (k == H9_KEY_MENU) return t;
        if (k == H9_KEY_UP) idx = (idx + 1u) % TONE_COUNT;
        else if (k == H9_KEY_DOWN) idx = (idx + TONE_COUNT - 1u) % TONE_COUNT;
        else if (k == H9_KEY_1) idx = 0u;
        else if (k == H9_KEY_2) idx = 1u;
        else if (k == H9_KEY_3) idx = 51u;
        else if (k == H9_KEY_4) idx = 155u;
        else if (k == H9_KEY_5) idx = index_of_tone(copy_src);
    }
}

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)api; (void)self;
    struct vfo_cfg v;
    memset(&v, 0, sizeof v);
    if (load_vfo(&v, VE_ACTIVE_SIDE)) return 0u;

    unsigned held = h9_key();
    struct h9_key_ramp inp = { .sample = (uint8_t)held, .stable = (uint8_t)held };
    unsigned sel = R_MOD; /* jump right to Modulation by default! */
    const char *msg = 0;

    for (;;) {
        gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
        ui_title(v.side ? "VFO EDIT [B]" : "VFO EDIT [A]");
        gfx_fill(0u, 16u, H9_WIDTH, 1u, UI_RULE);
        unsigned top = sel < 2u ? 0u : sel - 2u;
        if (top + VISIBLE_ROWS > ROW_COUNT) top = ROW_COUNT - VISIBLE_ROWS;
        for (unsigned r = 0u; r < VISIBLE_ROWS; ++r) {
            draw_row(top + r, 18u + r * 14u, (top + r) == sel, &v);
        }
        if (msg) gfx_text(UI_LEFT, 105u, msg, 26u, 1u, UI_OK, UI_BG);
        else if (v.shift != 0u) {
            uint32_t tx = calc_tx_freq(&v);
            char pbuf[18];
            pbuf[0] = 'T'; pbuf[1] = 'X'; pbuf[2] = ' ';
            p_freq(pbuf + 3u, tx);
            gfx_text(UI_LEFT, 105u, pbuf, 16u, 1u, UI_ACCENT, UI_BG);
        }
        ui_footer("0:SAVE MENU:EDIT BACK");

        unsigned k = next_key(&inp);
        msg = 0;
        if (k == H9_KEY_BACK) break;
        if (k == H9_KEY_UP) sel = (sel + ROW_COUNT - 1u) % ROW_COUNT;
        else if (k == H9_KEY_DOWN) sel = (sel + 1u) % ROW_COUNT;
        else if (k == 2u /* H9_KEY_0 */ || (k == H9_KEY_MENU && sel == R_SAVE)) {
            int err = save_vfo(&v);
            msg = err == 0 ? "SAVED & APPLIED!" : err == 2 ? "RADIO BUSY (IDLE/NO TX)" : "WRITE/VERIFY ERROR";
        } else if (k == H9_KEY_MENU || k == KEY_HASH) {
            if (sel == R_SIDE) load_vfo(&v, v.side ^ 1u);
            else if (sel == R_FREQ) v.freq = edit_mhz(&inp, "VFO RX FREQ (MHZ)", v.freq, MIN_RX, MAX_RX);
            else if (sel == R_MOD) v.mod ^= 1u;
            else if (sel == R_WIDTH) v.width ^= 1u;
            else if (sel == R_POWER) v.power = (uint8_t)((v.power + 1u) % 3u);
            else if (sel == R_SHIFT) v.shift = (uint8_t)((v.shift + 1u) % 3u);
            else if (sel == R_OFFSET) v.offset = edit_offset(&inp, v.offset);
            else if (sel == R_RX_TONE) v.rx_tone = edit_tone(&inp, "RX CTCSS / DCS", v.rx_tone, v.tx_tone);
            else if (sel == R_TX_TONE) v.tx_tone = edit_tone(&inp, "TX CTCSS / DCS", v.tx_tone, v.rx_tone);
            else if (sel == R_BCL) v.bcl ^= 1u;
        }
    }

    gfx_wait_release();
    return 0u;
}
