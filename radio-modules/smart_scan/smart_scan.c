/* SMART SCAN: Auto-squelch frequency range scanner with activity stop/resume for TD-H9.
 * Linked at 0x29F00 using API 5 flash helpers; no .data/.bss or heap used. */
#include <stdint.h>
#include "app_theme.h"
#include "h9mod.h"
#include "key_ramp.h"

void *memset(void *dst, int value, unsigned n);

unsigned scan_read_reg(unsigned reg);
void scan_write_reg(unsigned reg, unsigned value);
void scan_retune(void);
void scan_filter(unsigned frequency);
void scan_internal_spk(unsigned enabled);
void scan_speaker(unsigned on);
void scan_wake(void);
#define scan_refresh() ((void (*)(unsigned))0x01E58E3Eu)(0u)

#define SCAN_TICK      (*(const volatile uint32_t *)0x1D8B0u)
#define SCAN_MOD       (*(volatile uint8_t *)(0x11AD0u + 37u))
#define SCAN_FREQ      (*(volatile uint32_t *)(0x11AD0u + 0x1BCu))
#define SCAN_BAND      (*(volatile uint8_t *)(0x11AD0u + 0x10CDu))
#define SCAN_RF_ASLEEP (*(const volatile uint8_t *)0x11B01u)
#define SCAN_SPK_STATE (*(const volatile uint8_t *)0x11B4Du)
#define SCAN_BT_SPK    (*(const volatile uint8_t *)(0xC0F0u + 204u))
#define CAL_TRIM_UHF  (*(const volatile int16_t *)0x12136u)
#define CAL_TRIM_VHF  (*(const volatile int16_t *)0x12138u)
#define SCAN_GPIO_OUT (*(volatile uint32_t *)0x1E5000u)
#define SCAN_GPIO_DIR (*(volatile uint32_t *)0x1E5008u)

enum {
    TX_ON = 0x4000u,
    MIN_RX = 1800000u,
    MAX_RX = 60000000u,
    SKIP_MAX = 32u,
    HITS_MAX = 6u,
    SHOW_HITS = 3u,
    METER_X = 3u,
    METER_Y = 58u,
    METER_W = 154u,
    METER_H = 7u,
    PROG_Y = 67u,
    PROG_H = 3u
};

enum {
    KEY_0 = 2, KEY_1 = 3, KEY_2 = 4, KEY_3 = 5, KEY_4 = 6,
    KEY_5 = 7, KEY_6 = 8, KEY_7 = 9, KEY_8 = 10, KEY_9 = 11, KEY_HASH = 20
};

enum {
    STATE_SCAN = 0,
    STATE_ACTIVE = 1,
    STATE_WAIT = 2,
    STATE_HOLD = 3
};

struct band_preset {
    const char *label;
    uint32_t f_start;
    uint32_t f_end;
    uint8_t step_idx;
    uint8_t am_mode;
};

static const uint8_t preserved_regs[] = {
    0x13, 0x30, 0x31, 0x32, 0x37, 0x38, 0x39, 0x43, 0x47, 0x48, 0x4A, 0x50, 0x51, 0x58, 0x70
};

static const uint32_t steps_10hz[] = {
    500u, 625u, 1000u, 1250u, 2500u, 5000u, 10000u
};
static const char *const step_labels[] = {
    "5K   ", "6.25K", "10K  ", "12.5K", "25K  ", "50K  ", "100K "
};

static const uint16_t hold_ticks[] = { 200u, 300u, 500u, 1000u, 0u };
static const char *const hold_labels[] = { "2s  ", "3s  ", "5s  ", "10s ", "STOP" };

static const struct band_preset presets[] = {
    { "CUSTOM", 14400000u, 14600000u, 3u, 0u },
    { "PMR446", 44600625u, 44619375u, 3u, 0u },
    { "2M HAM", 14400000u, 14600000u, 3u, 0u },
    { "70CM  ", 43000000u, 44000000u, 4u, 0u },
    { "AIRBND", 11800000u, 13700000u, 4u, 1u },
    { "MARINE", 15600000u, 15800000u, 4u, 0u },
    { "CB 27M",  2696500u,  2740500u, 2u, 0u }
};

struct saved_radio {
    uint32_t frequency;
    uint32_t gpio_out;
    uint32_t gpio_dir;
    uint16_t regs[sizeof preserved_regs];
    uint8_t mod;
    uint8_t band;
    uint8_t bt_spk;
    uint8_t spk;
};

struct hit_entry {
    uint32_t freq;
    uint16_t count;
    uint8_t peak_db;
    uint8_t pad;
};

struct smart_state {
    uint32_t f_start;
    uint32_t f_end;
    uint32_t cur_freq;
    uint32_t vfo_freq;
    uint32_t units_per_ms;
    uint32_t draw_tick;
    uint32_t active_since;
    uint32_t wait_start;
    uint16_t rx_reg30;
    unsigned preset_idx;
    unsigned step_idx;
    unsigned hold_idx;
    unsigned am_mode;
    unsigned state;
    unsigned floor_db;
    unsigned margin_db;
    unsigned cur_db;
    unsigned cur_noise;
    unsigned skip_count;
    unsigned hit_count;
    uint8_t vfo_am;
    uint8_t band_init;
    struct h9_key_ramp keys;
    uint32_t skips[SKIP_MAX];
    struct hit_entry hits[HITS_MAX];
};

static void spin_unit(void)
{
    for (volatile unsigned i = 0; i < 64u; ++i) {
    }
}

static void busy_spin_units(uint32_t units)
{
    for (uint32_t u = 0; u < units; ++u)
        spin_unit();
}

static uint32_t calibrate_ms(void)
{
    uint32_t start = SCAN_TICK;
    for (uint32_t guard = 0; guard < 10000u && SCAN_TICK == start; ++guard)
        spin_unit();
    uint32_t t0 = SCAN_TICK;
    uint32_t units = 0;
    while ((uint32_t)(SCAN_TICK - t0) < 2u && units < 20000u) {
        spin_unit();
        ++units;
    }
    uint32_t per_ms = units / 20u;
    if (per_ms < 20u) per_ms = 20u;
    if (per_ms > 1000u) per_ms = 1000u;
    return per_ms;
}

static void tune_stock(uint32_t freq, unsigned am_mode)
{
    if (freq < MIN_RX) freq = MIN_RX;
    if (freq > MAX_RX) freq = MAX_RX;
    if (SCAN_RF_ASLEEP) scan_wake();
    SCAN_MOD = (uint8_t)(am_mode ? 1u : 0u);
    SCAN_FREQ = freq;
    SCAN_BAND = (uint8_t)(freq > 29999999u);
    scan_retune();
    scan_filter(freq);
}

static void tune_raw(uint32_t freq, uint16_t rx_reg30, uint32_t settle_units)
{
    int16_t trim = (freq > 29999999u) ? CAL_TRIM_UHF : CAL_TRIM_VHF;
    int32_t adj = (int32_t)freq + (int32_t)(trim / 10);
    if (adj < (int32_t)MIN_RX) adj = (int32_t)MIN_RX;
    if (adj > (int32_t)MAX_RX) adj = (int32_t)MAX_RX;
    uint32_t f = (uint32_t)adj;
    scan_write_reg(0x38u, (unsigned)(f & 0xFFFFu));
    scan_write_reg(0x39u, (unsigned)((f >> 16) & 0xFFFFu));
    scan_write_reg(0x30u, 0u);
    scan_write_reg(0x30u, rx_reg30);
    busy_spin_units(settle_units);
}

static unsigned read_db(void)
{
    unsigned sum = 0;
    for (unsigned i = 0; i < 4u; ++i)
        sum += scan_read_reg(0x67u) & 0x1FFu;
    unsigned db = (sum >> 2) >> 1;
    if (db > 255u) db = 255u;
    return db;
}

static unsigned read_noise(void)
{
    return scan_read_reg(0x65u) & 0x7Fu;
}

static void set_audio(unsigned on, uint16_t rx_reg30, unsigned am_mode)
{
    if (on) {
        scan_write_reg(0x47u, am_mode ? 0x6740u : 0x6140u);
        scan_write_reg(0x30u, (unsigned)(rx_reg30 | 0x0200u));
        SCAN_GPIO_DIR &= ~8u;
        SCAN_GPIO_OUT |= 8u;
        scan_speaker(1u);
        scan_internal_spk(1u);
    } else {
        scan_write_reg(0x30u, rx_reg30);
        SCAN_GPIO_OUT &= ~8u;
        scan_speaker(0u);
        scan_internal_spk(0u);
    }
}

static void capture_radio(struct saved_radio *s)
{
    if (SCAN_RF_ASLEEP) scan_wake();
    s->frequency = SCAN_FREQ;
    s->mod = SCAN_MOD;
    s->band = SCAN_BAND;
    s->bt_spk = SCAN_BT_SPK;
    s->spk = SCAN_SPK_STATE & 1u;
    s->gpio_out = SCAN_GPIO_OUT & 8u;
    s->gpio_dir = SCAN_GPIO_DIR & 8u;
    for (unsigned i = 0; i < sizeof preserved_regs; ++i)
        s->regs[i] = (uint16_t)scan_read_reg(preserved_regs[i]);
}

static void restore_radio(const struct saved_radio *s)
{
    set_audio(0u, 0xBDF5u, 0u);
    while (scan_read_reg(0x30u) & TX_ON) h9_delay(10u);
    SCAN_MOD = s->mod;
    SCAN_FREQ = s->frequency;
    SCAN_BAND = s->band;
    scan_refresh();
    scan_retune();
    scan_filter(s->frequency);
    for (unsigned i = 0; i < sizeof preserved_regs; ++i)
        scan_write_reg(preserved_regs[i], s->regs[i]);
    scan_internal_spk(s->bt_spk);
    scan_speaker(s->spk);
    SCAN_GPIO_OUT = (SCAN_GPIO_OUT & ~8u) | s->gpio_out;
    SCAN_GPIO_DIR = (SCAN_GPIO_DIR & ~8u) | s->gpio_dir;
}

static void enter_scan_band(struct smart_state *st, uint32_t freq)
{
    uint8_t want_tag = (uint8_t)(((freq > 29999999u) ? 2u : 1u) | (st->am_mode ? 4u : 0u));
    if (st->band_init != want_tag) {
        tune_stock(freq, st->am_mode);
        scan_write_reg(0x70u, 0u);
        scan_write_reg(0x58u, 0u);
        unsigned r30 = scan_read_reg(0x30u);
        uint16_t rx = (uint16_t)((r30 & ~0x0200u) | 0x0005u);
        if ((rx & 0xF000u) != 0xB000u) rx = 0xBDF5u;
        st->rx_reg30 = rx;
        set_audio(0u, st->rx_reg30, st->am_mode);
        st->band_init = want_tag;
    }
}

static unsigned threshold_db(const struct smart_state *st)
{
    unsigned thr = st->floor_db + st->margin_db;
    if (thr > 250u) thr = 250u;
    return thr;
}

static void calibrate_floor(struct smart_state *st, uint32_t settle)
{
    uint8_t samples[8];
    uint32_t span = (st->f_end > st->f_start) ? (st->f_end - st->f_start) : 0u;
    st->band_init = 0u;
    for (unsigned i = 0u; i < 8u; ++i) {
        if (scan_read_reg(0x30u) & TX_ON) break;
        uint32_t f = st->f_start + (span >> 3) * i;
        if (f > st->f_end) f = st->f_end;
        enter_scan_band(st, f);
        tune_raw(f, st->rx_reg30 ? st->rx_reg30 : 0xBDF5u, settle);
        samples[i] = (uint8_t)read_db();
    }
    for (unsigned i = 0u; i < 7u; ++i) {
        for (unsigned j = i + 1u; j < 8u; ++j) {
            if (samples[j] < samples[i]) {
                uint8_t tmp = samples[i];
                samples[i] = samples[j];
                samples[j] = tmp;
            }
        }
    }
    st->floor_db = span ? samples[1] : samples[0];
    if (st->floor_db < 10u) st->floor_db = 10u;
    st->band_init = 0u;
}

static int is_skipped(const struct smart_state *st, uint32_t freq)
{
    for (unsigned i = 0u; i < st->skip_count; ++i)
        if (st->skips[i] == freq) return 1;
    return 0;
}

static void add_skip(struct smart_state *st, uint32_t freq)
{
    if (is_skipped(st, freq)) return;
    if (st->skip_count < SKIP_MAX) {
        st->skips[st->skip_count++] = freq;
    } else {
        for (unsigned i = 1u; i < SKIP_MAX; ++i)
            st->skips[i - 1u] = st->skips[i];
        st->skips[SKIP_MAX - 1u] = freq;
    }
}

static void record_hit(struct smart_state *st, uint32_t freq, unsigned db)
{
    int found = -1;
    for (unsigned i = 0u; i < st->hit_count; ++i) {
        if (st->hits[i].freq == freq) {
            found = (int)i;
            break;
        }
    }
    struct hit_entry cur;
    if (found >= 0) {
        cur = st->hits[found];
        if (cur.count < 999u) cur.count++;
        if (db > cur.peak_db) cur.peak_db = (uint8_t)db;
        for (unsigned i = (unsigned)found; i > 0u; --i)
            st->hits[i] = st->hits[i - 1u];
        st->hits[0] = cur;
    } else {
        cur.freq = freq;
        cur.count = 1u;
        cur.peak_db = (uint8_t)db;
        cur.pad = 0u;
        unsigned limit = st->hit_count < HITS_MAX ? st->hit_count : (HITS_MAX - 1u);
        for (unsigned i = limit; i > 0u; --i)
            st->hits[i] = st->hits[i - 1u];
        st->hits[0] = cur;
        if (st->hit_count < HITS_MAX) st->hit_count++;
    }
}

static void advance_freq(struct smart_state *st)
{
    uint32_t step = steps_10hz[st->step_idx];
    uint32_t nf = st->cur_freq + step;
    if (nf > st->f_end || nf < st->f_start)
        nf = st->f_start;
    st->cur_freq = nf;
}

static char *append_str(char *out, const char *s)
{
    while (*s) *out++ = *s++;
    *out = 0;
    return out;
}

static char *append_num(char *out, unsigned v, unsigned width)
{
    char rev[10];
    unsigned n = 0;
    do { rev[n++] = (char)('0' + (v % 10u)); v /= 10u; } while (v);
    while (n < width) rev[n++] = '0';
    while (n) *out++ = rev[--n];
    *out = 0;
    return out;
}

static char *append_freq(char *out, uint32_t f10)
{
    out = append_num(out, (unsigned)(f10 / 100000u), 1u);
    *out++ = '.';
    return append_num(out, (unsigned)(f10 % 100000u), 5u);
}

static char *append_freq_short(char *out, uint32_t f10)
{
    unsigned mhz = (unsigned)(f10 / 100000u);
    unsigned tenth = (unsigned)((f10 % 100000u) / 10000u);
    out = append_num(out, mhz, 1u);
    *out++ = '.';
    *out++ = (char)('0' + tenth);
    *out = 0;
    return out;
}

static char *append_dbm(char *out, unsigned db)
{
    int dbm = (int)db - 160;
    if (dbm < 0) { *out++ = '-'; dbm = -dbm; }
    out = append_num(out, (unsigned)dbm, 1u);
    return append_str(out, "dB");
}

static void pad_buf(char *buf, char *end, unsigned width)
{
    unsigned len = (unsigned)(end - buf);
    while (len < width) buf[len++] = ' ';
    buf[width] = 0;
}

static void draw_screen(const struct smart_state *st)
{
    char buf[30];
    char *p;

    /* Header right badge: preset (6) + space + AM/FM (2) = 9 chars at x=103 */
    p = append_str(buf, presets[st->preset_idx].label);
    *p++ = ' ';
    p = append_str(p, st->am_mode ? "AM" : "FM");
    pad_buf(buf, p, 9u);
    gfx_text(103u, UI_TITLE_Y, buf, 9u, 1u, st->am_mode ? UI_ACCENT : UI_HINT, UI_BG);

    /* Large frequency readout (x=3..111, y=19..34) */
    uint16_t fcol = (st->state == STATE_ACTIVE) ? UI_OK :
                    (st->state == STATE_HOLD) ? UI_ACCENT : UI_TEXT;
    p = append_freq(buf, st->cur_freq);
    pad_buf(buf, p, 9u);
    gfx_text(UI_LEFT, 19u, buf, 9u, 2u, fcol, UI_BG);

    /* Right status column (x=116) */
    gfx_text(116u, 19u, "MHz   ", 6u, 1u, UI_DIM, UI_BG);
    if (st->state == STATE_ACTIVE) {
        gfx_text(116u, 28u, "ACTV  ", 6u, 1u, UI_OK, UI_BG);
    } else if (st->state == STATE_HOLD) {
        gfx_text(116u, 28u, "HOLD  ", 6u, 1u, UI_ACCENT, UI_BG);
    } else if (st->state == STATE_WAIT) {
        uint16_t hticks = hold_ticks[st->hold_idx];
        if (hticks == 0u) {
            gfx_text(116u, 28u, "PAUS  ", 6u, 1u, UI_HINT, UI_BG);
        } else {
            uint32_t el = (uint32_t)(SCAN_TICK - st->wait_start);
            unsigned rem = (el < hticks) ? ((hticks - el + 99u) / 100u) : 0u;
            p = append_str(buf, "W ");
            p = append_num(p, rem, 1u);
            p = append_str(p, "s");
            pad_buf(buf, p, 6u);
            gfx_text(116u, 28u, buf, 6u, 1u, UI_HINT, UI_BG);
        }
    } else {
        gfx_text(116u, 28u, "SCAN  ", 6u, 1u, UI_DIM, UI_BG);
    }

    /* Range + Step + Hold line (y=38) */
    p = append_freq_short(buf, st->f_start);
    *p++ = '-';
    p = append_freq_short(p, st->f_end);
    *p++ = ' ';
    p = append_str(p, step_labels[st->step_idx]);
    *p++ = ' ';
    p = append_str(p, hold_labels[st->hold_idx]);
    pad_buf(buf, p, 26u);
    gfx_text(UI_LEFT, 38u, buf, 26u, 1u, UI_TEXT, UI_BG);

    /* Signal + Threshold + Skip count (y=48) */
    unsigned thr = threshold_db(st);
    p = append_dbm(buf, st->cur_db);
    p = append_str(p, " T");
    p = append_dbm(p, thr);
    p = append_str(p, "(+");
    p = append_num(p, st->margin_db, 1u);
    p = append_str(p, ") K:");
    p = append_num(p, st->skip_count, 1u);
    pad_buf(buf, p, 26u);
    gfx_text(UI_LEFT, 48u, buf, 26u, 1u,
             (st->state == STATE_ACTIVE) ? UI_OK : UI_DIM, UI_BG);

    /* S-meter bar (y=58..64) over [floor_db - 4, floor_db + 48] */
    unsigned base_db = st->floor_db > 4u ? (st->floor_db - 4u) : 0u;
    const unsigned span_db = 52u;
    unsigned fill_w = 0u;
    if (st->cur_db > base_db) {
        fill_w = ((st->cur_db - base_db) * METER_W) / span_db;
        if (fill_w > METER_W) fill_w = METER_W;
    }
    unsigned thr_x = ((thr - base_db) * METER_W) / span_db;
    if (thr_x + 2u > METER_W) thr_x = METER_W - 2u;

    gfx_fill(METER_X, METER_Y, METER_W, METER_H, 0x1082u);
    if (fill_w) {
        uint16_t mcol = (st->cur_db >= thr) ? UI_OK : 0x05FFu;
        gfx_fill(METER_X, METER_Y, fill_w, METER_H, mcol);
    }
    gfx_fill(METER_X + thr_x, METER_Y, 2u, METER_H, UI_ACCENT);

    /* Range scan progress bar (y=67..69) using 32-bit scaled math */
    unsigned prog_w = METER_W;
    if (st->f_end > st->f_start) {
        uint32_t span4 = (st->f_end - st->f_start) >> 4;
        uint32_t pos4 = (st->cur_freq > st->f_start) ? ((st->cur_freq - st->f_start) >> 4) : 0u;
        if (span4 > 0u) {
            prog_w = (pos4 * METER_W) / span4;
            if (prog_w > METER_W) prog_w = METER_W;
        }
    }
    gfx_fill(METER_X, PROG_Y, METER_W, PROG_H, 0x2104u);
    if (prog_w)
        gfx_fill(METER_X, PROG_Y, prog_w, PROG_H, UI_HINT);

    /* Recent active hits list (y=74, 83, 92) */
    if (st->hit_count == 0u) {
        gfx_text(UI_LEFT, 74u, "NO ACTIVE SIGNALS YET     ", 26u, 1u, UI_DIM, UI_BG);
        gfx_text(UI_LEFT, 83u, "                          ", 26u, 1u, UI_DIM, UI_BG);
        gfx_text(UI_LEFT, 92u, "                          ", 26u, 1u, UI_DIM, UI_BG);
    } else {
        for (unsigned i = 0u; i < SHOW_HITS; ++i) {
            unsigned y = 74u + i * 9u;
            if (i < st->hit_count) {
                const struct hit_entry *h = &st->hits[i];
                p = append_num(buf, i + 1u, 1u);
                *p++ = ' ';
                p = append_freq(p, h->freq);
                *p++ = ' ';
                p = append_dbm(p, h->peak_db);
                p = append_str(p, " x");
                p = append_num(p, h->count, 1u);
                pad_buf(buf, p, 26u);
                uint16_t hcol = (i == 0u && (st->state == STATE_ACTIVE || st->state == STATE_WAIT))
                    ? UI_OK : (i == 0u ? UI_TEXT : UI_DIM);
                gfx_text(UI_LEFT, y, buf, 26u, 1u, hcol, UI_BG);
            } else {
                gfx_text(UI_LEFT, y, "                          ", 26u, 1u, UI_DIM, UI_BG);
            }
        }
    }

    /* Context hint row (y=105) */
    if (st->state == STATE_HOLD)
        gfx_text(UI_LEFT, 105u, "U/D TUNE MNU SCAN 0 SKIP  ", 26u, 1u, UI_HINT, UI_BG);
    else if (st->state == STATE_ACTIVE || st->state == STATE_WAIT)
        gfx_text(UI_LEFT, 105u, "5 NEXT  0 SKIP  MNU HOLD  ", 26u, 1u, UI_HINT, UI_BG);
    else
        gfx_text(UI_LEFT, 105u, "U/D THR 4/6 STP 7DLY 3CAL ", 26u, 1u, UI_DIM, UI_BG);
}

static void draw_static_chrome(const struct smart_state *st)
{
    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title("SMART SCAN");
    gfx_fill(0u, 16u, H9_WIDTH, 1u, UI_RULE);
    gfx_fill(0u, 72u, H9_WIDTH, 1u, UI_RULE);
    ui_footer("MNU HLD 1AM 2BND 0SKP 9/#");
    draw_screen(st);
}

static void draw_freq_input(const char *digits, unsigned len, const char *err)
{
    char line[12];
    unsigned pos = 0u;
    for (unsigned i = 0u; i < 8u; ++i) {
        if (i == 3u) line[pos++] = '.';
        line[pos++] = (i < len) ? digits[i] : '_';
    }
    line[pos] = 0;
    gfx_fill(0u, 44u, H9_WIDTH, 48u, UI_BG);
    gfx_text(8u, 48u, line, 9u, 2u, UI_EDIT, UI_BG);
    gfx_text(122u, 56u, "MHz", 3u, 1u, UI_ACCENT, UI_BG);
    if (err)
        gfx_text(UI_LEFT, 82u, err, 26u, 1u, UI_DANGER, UI_BG);
}

static uint32_t enter_frequency(struct smart_state *st, const char *title, uint32_t cur_val)
{
    set_audio(0u, st->rx_reg30 ? st->rx_reg30 : 0xBDF5u, st->am_mode);

    char digits[8];
    unsigned len = 0u;
    char cur[28];
    char *p = append_str(cur, "CUR ");
    p = append_freq(p, cur_val);
    append_str(p, " MHz");

    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title(title);
    gfx_text(UI_LEFT, 22u, cur, 26u, 1u, UI_DIM, UI_BG);
    gfx_text(UI_LEFT, 96u, "EX: 4460=446.0  18-600M", 26u, 1u, UI_DIM, UI_BG);
    ui_footer("0-9 NUM  MNU OK  BK DEL");
    draw_freq_input(digits, len, 0);
    gfx_wait_release();

    for (;;) {
        if (scan_read_reg(0x30u) & TX_ON) return 0u;
        h9_delay(2u);
        unsigned key = h9_key_ramp(&st->keys, h9_key(), SCAN_TICK, 0u);
        if (!key) continue;

        if (key >= KEY_0 && key <= KEY_9) {
            if (len < 8u) {
                digits[len++] = (char)('0' + (key - KEY_0));
                draw_freq_input(digits, len, 0);
            }
        } else if (key == H9_KEY_BACK) {
            if (len > 0u) {
                len--;
                draw_freq_input(digits, len, 0);
            } else {
                gfx_wait_release();
                return 0u;
            }
        } else if (key == H9_KEY_MENU) {
            if (len == 0u) {
                gfx_wait_release();
                return 0u;
            }
            uint32_t val = 0u;
            for (unsigned i = 0u; i < len; ++i)
                val = val * 10u + (unsigned)(digits[i] - '0');
            for (unsigned i = len; i < 8u; ++i)
                val *= 10u;
            if (len >= 3u && val >= MIN_RX && val <= MAX_RX) {
                gfx_wait_release();
                return val;
            }
            len = 0u;
            draw_freq_input(digits, len, "OUT OF RANGE (18-600)");
        }
    }
}

static void load_preset(struct smart_state *st, unsigned idx)
{
    st->preset_idx = idx;
    if (idx == 0u) {
        st->f_start = (st->vfo_freq >= MIN_RX + 100000u) ? (st->vfo_freq - 100000u) : MIN_RX;
        st->f_end = (st->vfo_freq + 100000u <= MAX_RX) ? (st->vfo_freq + 100000u) : MAX_RX;
        st->step_idx = 3u;
        st->am_mode = st->vfo_am;
    } else {
        st->f_start = presets[idx].f_start;
        st->f_end = presets[idx].f_end;
        st->step_idx = presets[idx].step_idx;
        st->am_mode = presets[idx].am_mode;
    }
    st->cur_freq = st->f_start;
    st->band_init = 0u;
}

static void start_hold_rx(struct smart_state *st)
{
    st->state = STATE_HOLD;
    st->band_init = 0u;
    tune_stock(st->cur_freq, st->am_mode);
    set_audio(1u, st->rx_reg30 ? st->rx_reg30 : 0xBDF5u, st->am_mode);
    h9_delay(4u);
    st->cur_db = read_db();
    st->cur_noise = read_noise();
    st->draw_tick = SCAN_TICK;
}

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)api;
    (void)self;

    if (scan_read_reg(0x30u) & TX_ON) return 0;

    struct saved_radio saved;
    capture_radio(&saved);

    struct smart_state st;
    memset(&st, 0, sizeof st);
    st.vfo_freq = (saved.frequency >= MIN_RX && saved.frequency <= MAX_RX) ? saved.frequency : 14500000u;
    st.vfo_am = (saved.mod == 1u) ? 1u : 0u;
    st.hold_idx = 1u;   /* 3s */
    st.margin_db = 10u; /* +10 dB above noise floor */
    st.units_per_ms = calibrate_ms();
    load_preset(&st, 0u);

    uint32_t settle = st.units_per_ms * 2u + (st.units_per_ms >> 1); /* ~2.5 ms */
    calibrate_floor(&st, settle);
    st.cur_db = st.floor_db;

    draw_static_chrome(&st);
    gfx_wait_release();

    unsigned poll_div = 0u;

    for (;;) {
        if (scan_read_reg(0x30u) & TX_ON) break;

        if (st.state == STATE_SCAN) {
            if (!is_skipped(&st, st.cur_freq)) {
                enter_scan_band(&st, st.cur_freq);
                tune_raw(st.cur_freq, st.rx_reg30, settle);
                unsigned db = read_db();
                st.cur_db = db;
                unsigned thr = threshold_db(&st);
                if (db >= thr) {
                    busy_spin_units(settle);
                    unsigned db2 = read_db();
                    if (db2 >= thr) {
                        tune_stock(st.cur_freq, st.am_mode);
                        set_audio(1u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
                        h9_delay(3u);
                        st.cur_db = read_db();
                        st.cur_noise = read_noise();
                        record_hit(&st, st.cur_freq, st.cur_db);
                        st.state = STATE_ACTIVE;
                        st.active_since = SCAN_TICK;
                        st.draw_tick = SCAN_TICK;
                        draw_screen(&st);
                    }
                }
            }
            if (st.state == STATE_SCAN) {
                advance_freq(&st);
                if (++poll_div >= 4u) {
                    poll_div = 0u;
                    h9_delay(1u);
                }
                if ((uint32_t)(SCAN_TICK - st.draw_tick) >= 10u) {
                    st.draw_tick = SCAN_TICK;
                    draw_screen(&st);
                }
            }
        } else if (st.state == STATE_ACTIVE) {
            h9_delay(2u);
            unsigned db = read_db();
            st.cur_db = db;
            st.cur_noise = read_noise();
            if (st.hit_count && st.hits[0].freq == st.cur_freq && db > st.hits[0].peak_db)
                st.hits[0].peak_db = (uint8_t)db;
            unsigned thr = threshold_db(&st);
            unsigned drop_thr = thr > 3u ? (thr - 3u) : 0u;
            if ((uint32_t)(SCAN_TICK - st.active_since) >= 25u && db < drop_thr) {
                set_audio(0u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
                st.state = STATE_WAIT;
                st.wait_start = SCAN_TICK;
                st.draw_tick = SCAN_TICK;
                draw_screen(&st);
            } else if ((uint32_t)(SCAN_TICK - st.draw_tick) >= 8u) {
                st.draw_tick = SCAN_TICK;
                draw_screen(&st);
            }
        } else if (st.state == STATE_WAIT) {
            h9_delay(2u);
            unsigned db = read_db();
            st.cur_db = db;
            unsigned thr = threshold_db(&st);
            if (db >= thr) {
                set_audio(1u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
                st.state = STATE_ACTIVE;
                st.active_since = SCAN_TICK;
                st.draw_tick = SCAN_TICK;
                draw_screen(&st);
            } else if (hold_ticks[st.hold_idx] > 0u &&
                       (uint32_t)(SCAN_TICK - st.wait_start) >= hold_ticks[st.hold_idx]) {
                advance_freq(&st);
                st.band_init = 0u;
                st.state = STATE_SCAN;
                st.draw_tick = SCAN_TICK;
                draw_screen(&st);
            } else if ((uint32_t)(SCAN_TICK - st.draw_tick) >= 10u) {
                st.draw_tick = SCAN_TICK;
                draw_screen(&st);
            }
        } else { /* STATE_HOLD */
            h9_delay(2u);
            if ((uint32_t)(SCAN_TICK - st.draw_tick) >= 10u) {
                st.draw_tick = SCAN_TICK;
                st.cur_db = read_db();
                st.cur_noise = read_noise();
                draw_screen(&st);
            }
        }

        unsigned key = h9_key_ramp(&st.keys, h9_key(), SCAN_TICK, 1u);
        if (!key) continue;
        if (key == H9_KEY_BACK) break;

        if (key == H9_KEY_MENU) {
            if (st.state == STATE_HOLD) {
                set_audio(0u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
                st.band_init = 0u;
                st.state = STATE_SCAN;
            } else {
                start_hold_rx(&st);
            }
            draw_screen(&st);
        } else if (key == H9_KEY_UP || key == H9_KEY_DOWN) {
            if (st.state == STATE_HOLD) {
                uint32_t step = steps_10hz[st.step_idx];
                if (key == H9_KEY_UP)
                    st.cur_freq = (st.cur_freq + step <= MAX_RX) ? (st.cur_freq + step) : MAX_RX;
                else
                    st.cur_freq = (st.cur_freq >= MIN_RX + step) ? (st.cur_freq - step) : MIN_RX;
                start_hold_rx(&st);
            } else {
                if (key == H9_KEY_UP && st.margin_db < 40u) st.margin_db += 2u;
                else if (key == H9_KEY_DOWN && st.margin_db > 2u) st.margin_db -= 2u;
            }
            draw_screen(&st);
        } else if (key == KEY_1) {
            st.am_mode ^= 1u;
            st.band_init = 0u;
            if (st.state == STATE_ACTIVE || st.state == STATE_HOLD) {
                tune_stock(st.cur_freq, st.am_mode);
                set_audio(1u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
            } else {
                set_audio(0u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
                calibrate_floor(&st, settle);
            }
            draw_screen(&st);
        } else if (key == KEY_2) {
            set_audio(0u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
            unsigned next_p = (st.preset_idx + 1u) % (sizeof presets / sizeof *presets);
            load_preset(&st, next_p);
            st.state = STATE_SCAN;
            calibrate_floor(&st, settle);
            st.cur_db = st.floor_db;
            draw_screen(&st);
        } else if (key == KEY_3) {
            unsigned was_hold = (st.state == STATE_HOLD);
            set_audio(0u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
            calibrate_floor(&st, settle);
            if (was_hold) start_hold_rx(&st);
            draw_screen(&st);
        } else if (key == KEY_4 || key == KEY_6) {
            if (key == KEY_4 && st.step_idx > 0u) st.step_idx--;
            else if (key == KEY_6 && st.step_idx + 1u < (sizeof steps_10hz / sizeof *steps_10hz)) st.step_idx++;
            draw_screen(&st);
        } else if (key == KEY_5) {
            if (st.state == STATE_ACTIVE || st.state == STATE_WAIT || st.state == STATE_HOLD) {
                set_audio(0u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
                advance_freq(&st);
                st.band_init = 0u;
                st.state = STATE_SCAN;
            } else if (st.hit_count > 0u) {
                st.cur_freq = st.hits[0].freq;
                start_hold_rx(&st);
            }
            draw_screen(&st);
        } else if (key == KEY_7) {
            st.hold_idx = (st.hold_idx + 1u) % (sizeof hold_ticks / sizeof *hold_ticks);
            draw_screen(&st);
        } else if (key == KEY_8) {
            st.skip_count = 0u;
            st.hit_count = 0u;
            draw_screen(&st);
        } else if (key == KEY_0) {
            set_audio(0u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
            add_skip(&st, st.cur_freq);
            advance_freq(&st);
            st.band_init = 0u;
            st.state = STATE_SCAN;
            draw_screen(&st);
        } else if (key == KEY_9 || key == KEY_HASH) {
            const char *t = (key == KEY_9) ? "SET START FREQ (F1)" : "SET END FREQ (F2)";
            uint32_t cur_v = (key == KEY_9) ? st.f_start : st.f_end;
            uint32_t nf = enter_frequency(&st, t, cur_v);
            if (nf) {
                st.preset_idx = 0u;
                if (key == KEY_9) st.f_start = nf;
                else st.f_end = nf;
                if (st.f_start > st.f_end) {
                    uint32_t tmp = st.f_start;
                    st.f_start = st.f_end;
                    st.f_end = tmp;
                }
                st.cur_freq = st.f_start;
                st.state = STATE_SCAN;
                calibrate_floor(&st, settle);
                st.cur_db = st.floor_db;
            }
            draw_static_chrome(&st);
            if (st.state == STATE_HOLD || st.state == STATE_ACTIVE)
                start_hold_rx(&st);
        }
    }

    restore_radio(&saved);
    gfx_wait_release();
    return 0;
}
