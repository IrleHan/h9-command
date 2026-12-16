/* BAND SCOPE: Fast RSSI spectrum scanner and peak listener for TD-H9.
 * Linked at 0x29F00 using API 5 flash helpers; no .data/.bss or heap used. */
#include <stdint.h>
#include "app_theme.h"
#include "h9mod.h"
#include "key_ramp.h"

void *memset(void *dst, int value, unsigned n);

unsigned scope_read_reg(unsigned reg);
void scope_write_reg(unsigned reg, unsigned value);
void scope_retune(void);
void scope_filter(unsigned frequency);
void scope_internal_spk(unsigned enabled);
void scope_speaker(unsigned on);
void scope_wake(void);
#define scope_refresh() ((void (*)(unsigned))0x01E58E3Eu)(0u)

#define SCOPE_TICK      (*(const volatile uint32_t *)0x1D8B0u)
#define SCOPE_MOD       (*(volatile uint8_t *)(0x11AD0u + 37u))
#define SCOPE_FREQ      (*(volatile uint32_t *)(0x11AD0u + 0x1BCu))
#define SCOPE_BAND      (*(volatile uint8_t *)(0x11AD0u + 0x10CDu))
#define SCOPE_RF_ASLEEP (*(const volatile uint8_t *)0x11B01u)
#define SCOPE_SPK_STATE (*(const volatile uint8_t *)0x11B4Du)
#define SCOPE_BT_SPK    (*(const volatile uint8_t *)(0xC0F0u + 204u))
#define CAL_TRIM_UHF   (*(const volatile int16_t *)0x12136u)
#define CAL_TRIM_VHF   (*(const volatile int16_t *)0x12138u)
#define SCOPE_GPIO_OUT (*(volatile uint32_t *)0x1E5000u)
#define SCOPE_GPIO_DIR (*(volatile uint32_t *)0x1E5008u)

enum {
    BINS = 50,
    BIN_W = 3,
    PLOT_X = 5,
    PLOT_Y = 42,
    PLOT_H = 60,
    CURSOR_Y = 104,
    TX_ON = 0x4000u,
    MIN_RX = 1800000u,
    MAX_RX = 60000000u,
    MIN_SPAN_DB = 32u,
    COL_BAR = 0x05FFu,
    COL_STRONG = 0x07E0u,
    COL_HOT = 0xFFE0u,
    COL_PEAK = 0xFFFFu,
    COL_GRID = 0x2104u
};

/* Keys: H9_KEY_0=2..9=11, Menu=12, Up=13, Down=14, Back=15, #=20. */
enum {
    KEY_0 = 2, KEY_1 = 3, KEY_2 = 4, KEY_3 = 5, KEY_4 = 6,
    KEY_5 = 7, KEY_6 = 8, KEY_7 = 9, KEY_8 = 10, KEY_9 = 11, KEY_HASH = 20
};

static const uint8_t preserved_regs[] = {
    0x13, 0x30, 0x31, 0x32, 0x37, 0x38, 0x39, 0x43, 0x47, 0x48, 0x4A, 0x50, 0x51, 0x58, 0x70
};

static const uint32_t steps_10hz[] = { 500u, 1250u, 2500u, 5000u, 10000u };
static const char *const step_labels[] = { "5K  ", "12.5", "25K ", "50K ", "100K" };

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

struct scope_state {
    uint32_t center;
    uint32_t units_per_ms;
    uint32_t rx_draw_tick;
    uint16_t rx_reg30;
    unsigned step_idx;
    unsigned cursor;
    unsigned bin;
    unsigned listening;
    unsigned am_mode;
    unsigned use_stock;
    unsigned sweep_count;
    unsigned sweep_peak_bin;
    unsigned sweep_peak_db;
    unsigned peak_bin;
    unsigned peak_db_val;
    unsigned rx_db;
    unsigned floor_db;
    unsigned span_db;
    uint8_t band_init;
    struct h9_key_ramp keys;
    uint8_t cur_db[BINS];
    uint8_t peak_db[BINS];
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
    uint32_t start = SCOPE_TICK;
    for (uint32_t guard = 0; guard < 10000u && SCOPE_TICK == start; ++guard)
        spin_unit();
    uint32_t t0 = SCOPE_TICK;
    uint32_t units = 0;
    while ((uint32_t)(SCOPE_TICK - t0) < 2u && units < 20000u) {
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
    if (SCOPE_RF_ASLEEP) scope_wake();
    SCOPE_MOD = (uint8_t)(am_mode ? 1u : 0u);
    SCOPE_FREQ = freq;
    SCOPE_BAND = (uint8_t)(freq > 29999999u);
    scope_retune();
    scope_filter(freq);
}

static void tune_raw(uint32_t freq, uint16_t rx_reg30, uint32_t settle_units)
{
    int16_t trim = (freq > 29999999u) ? CAL_TRIM_UHF : CAL_TRIM_VHF;
    int64_t adj = (int64_t)freq + (int32_t)(trim / 10);
    if (adj < (int64_t)MIN_RX) adj = MIN_RX;
    if (adj > (int64_t)MAX_RX) adj = MAX_RX;
    uint32_t f = (uint32_t)adj;
    scope_write_reg(0x38u, (unsigned)(f & 0xFFFFu));
    scope_write_reg(0x39u, (unsigned)((f >> 16) & 0xFFFFu));
    scope_write_reg(0x30u, 0u);
    scope_write_reg(0x30u, rx_reg30);
    busy_spin_units(settle_units);
}

static uint32_t bin_freq(uint32_t center, unsigned step_idx, unsigned bin)
{
    uint32_t step = steps_10hz[step_idx];
    int32_t delta = ((int32_t)bin - (BINS / 2)) * (int32_t)step;
    int64_t f = (int64_t)center + delta;
    if (f < (int64_t)MIN_RX) return MIN_RX;
    if (f > (int64_t)MAX_RX) return MAX_RX;
    return (uint32_t)f;
}

static unsigned read_db(void)
{
    unsigned sum = 0;
    for (unsigned i = 0; i < 4u; ++i)
        sum += scope_read_reg(0x67u) & 0x1FFu;
    unsigned rssi = sum >> 2;
    unsigned db = rssi >> 1;
    if (db > 255u) db = 255u;
    return db;
}

static unsigned db_to_height(unsigned db, unsigned floor_db, unsigned span_db)
{
    if (db <= floor_db) return 1u;
    unsigned diff = db - floor_db;
    unsigned h = (diff * PLOT_H) / span_db + 1u;
    if (h > PLOT_H) h = PLOT_H;
    return h;
}

static void set_audio(unsigned on, uint16_t rx_reg30, unsigned am_mode)
{
    if (on) {
        scope_write_reg(0x47u, am_mode ? 0x6740u : 0x6140u);
        scope_write_reg(0x30u, (unsigned)(rx_reg30 | 0x0200u));
        SCOPE_GPIO_DIR &= ~8u;
        SCOPE_GPIO_OUT |= 8u;
        scope_speaker(1u);
        scope_internal_spk(1u);
    } else {
        scope_write_reg(0x30u, rx_reg30);
        SCOPE_GPIO_OUT &= ~8u;
        scope_speaker(0u);
        scope_internal_spk(0u);
    }
}

static void capture_radio(struct saved_radio *s)
{
    if (SCOPE_RF_ASLEEP) scope_wake();
    s->frequency = SCOPE_FREQ;
    s->mod = SCOPE_MOD;
    s->band = SCOPE_BAND;
    s->bt_spk = SCOPE_BT_SPK;
    s->spk = SCOPE_SPK_STATE & 1u;
    s->gpio_out = SCOPE_GPIO_OUT & 8u;
    s->gpio_dir = SCOPE_GPIO_DIR & 8u;
    for (unsigned i = 0; i < sizeof preserved_regs; ++i)
        s->regs[i] = (uint16_t)scope_read_reg(preserved_regs[i]);
}

static void restore_radio(const struct saved_radio *s)
{
    set_audio(0u, 0xBDF5u, 0u);
    while (scope_read_reg(0x30u) & TX_ON) h9_delay(10u);
    SCOPE_MOD = s->mod;
    SCOPE_FREQ = s->frequency;
    SCOPE_BAND = s->band;
    scope_refresh();
    scope_retune();
    scope_filter(s->frequency);
    for (unsigned i = 0; i < sizeof preserved_regs; ++i)
        scope_write_reg(preserved_regs[i], s->regs[i]);
    scope_internal_spk(s->bt_spk);
    scope_speaker(s->spk);
    SCOPE_GPIO_OUT = (SCOPE_GPIO_OUT & ~8u) | s->gpio_out;
    SCOPE_GPIO_DIR = (SCOPE_GPIO_DIR & ~8u) | s->gpio_dir;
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

static char *append_dbm(char *out, unsigned db)
{
    int dbm = (int)db - 160;
    if (dbm < 0) { *out++ = '-'; dbm = -dbm; }
    out = append_num(out, (unsigned)dbm, 1u);
    return append_str(out, "dBm");
}

static void draw_header(const struct scope_state *st)
{
    char buf[28];
    char *p;
    p = append_str(buf, step_labels[st->step_idx]);
    *p++ = ' ';
    p = append_str(p, st->am_mode ? "AM " : "FM ");
    *p++ = st->use_stock ? 'S' : 'R';
    *p = 0;
    gfx_text(H9_WIDTH - UI_LEFT - 8u * 6u, UI_TITLE_Y, buf, 8u, 1u,
             st->am_mode ? UI_ACCENT : (st->listening ? UI_OK : UI_HINT), UI_BG);

    uint32_t cf = bin_freq(st->center, st->step_idx, st->cursor);
    p = append_freq(buf, cf);
    *p++ = ' ';
    if (st->listening) {
        append_str(p, "RX ON   ");
    } else if (st->cur_db[st->cursor]) {
        p = append_dbm(p, st->cur_db[st->cursor]);
        append_str(p, "      ");
    } else {
        append_str(p, "MHz     ");
    }
    gfx_text(UI_LEFT, 19u, buf, 22u, 1u, st->listening ? UI_OK : UI_TEXT, UI_BG);

    if (st->listening) {
        p = append_str(buf, "SIG ");
        p = append_dbm(p, st->rx_db);
        append_str(p, "              ");
        gfx_text(UI_LEFT, 29u, buf, 26u, 1u, UI_OK, UI_BG);
    } else if (st->peak_db_val) {
        uint32_t pf = bin_freq(st->center, st->step_idx, st->peak_bin);
        p = append_str(buf, "PK ");
        p = append_freq(p, pf);
        *p++ = ' ';
        p = append_dbm(p, st->peak_db_val);
        append_str(p, "    ");
        gfx_text(UI_LEFT, 29u, buf, 26u, 1u, UI_ACCENT, UI_BG);
    } else {
        gfx_text(UI_LEFT, 29u, "SCANNING...               ", 26u, 1u, UI_DIM, UI_BG);
    }
}

static void draw_bin(const struct scope_state *st, unsigned b)
{
    unsigned x = PLOT_X + b * BIN_W;
    unsigned cdb = st->cur_db[b];
    unsigned pdb = st->peak_db[b];
    unsigned h = cdb ? db_to_height(cdb, st->floor_db, st->span_db) : 0u;
    unsigned ph = pdb ? db_to_height(pdb, st->floor_db, st->span_db) : 0u;
    unsigned bg_h = PLOT_H - h;
    if (bg_h)
        gfx_fill(x, PLOT_Y, 2u, bg_h, UI_BG);
    if (h) {
        uint16_t col = (b == st->cursor) ? COL_HOT : (h > 36u ? COL_STRONG : COL_BAR);
        gfx_fill(x, PLOT_Y + PLOT_H - h, 2u, h, col);
    }
    if (ph > h)
        gfx_fill(x, PLOT_Y + PLOT_H - ph, 2u, 1u, COL_PEAK);
    gfx_fill(x, CURSOR_Y, 2u, 3u, (b == st->cursor) ? UI_ACCENT : COL_GRID);
}

static void draw_full_plot(const struct scope_state *st)
{
    gfx_fill(0u, PLOT_Y - 2u, H9_WIDTH, PLOT_H + 10u, UI_BG);
    gfx_fill(PLOT_X, PLOT_Y - 1u, BINS * BIN_W - 1u, 1u, COL_GRID);
    gfx_fill(PLOT_X, PLOT_Y + PLOT_H, BINS * BIN_W - 1u, 1u, COL_GRID);
    for (unsigned b = 0; b < BINS; ++b)
        draw_bin(st, b);
}

static void clear_peaks(struct scope_state *st)
{
    memset(st->cur_db, 0, sizeof st->cur_db);
    memset(st->peak_db, 0, sizeof st->peak_db);
    st->sweep_peak_db = 0;
    st->sweep_peak_bin = st->cursor;
    st->peak_db_val = 0;
    st->peak_bin = st->cursor;
    st->floor_db = 0;
    st->span_db = MIN_SPAN_DB;
    st->sweep_count = 0;
}

static void enter_scan_band(struct scope_state *st)
{
    uint8_t want_tag = (uint8_t)(((st->center > 29999999u) ? 2u : 1u) | (st->am_mode ? 4u : 0u));
    if (st->band_init != want_tag) {
        tune_stock(st->center, st->am_mode);
        scope_write_reg(0x70u, 0u);
        scope_write_reg(0x58u, 0u);
        unsigned r30 = scope_read_reg(0x30u);
        uint16_t rx = (uint16_t)((r30 & ~0x0200u) | 0x0005u);
        if ((rx & 0xF000u) != 0xB000u) rx = 0xBDF5u;
        st->rx_reg30 = rx;
        set_audio(0u, st->rx_reg30, st->am_mode);
        st->band_init = want_tag;
    }
}

static void start_listen(struct scope_state *st)
{
    st->listening = 1u;
    st->band_init = 0u;
    tune_stock(bin_freq(st->center, st->step_idx, st->cursor), st->am_mode);
    set_audio(1u, st->rx_reg30 ? st->rx_reg30 : 0xBDF5u, st->am_mode);
    h9_delay(10u);
    st->rx_db = read_db();
    st->rx_draw_tick = SCOPE_TICK;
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

static uint32_t enter_frequency(struct scope_state *st)
{
    if (st->listening) set_audio(0u, st->rx_reg30 ? st->rx_reg30 : 0xBDF5u, st->am_mode);

    char digits[8];
    unsigned len = 0u;
    char cur[28];
    char *p = append_str(cur, "CUR ");
    p = append_freq(p, st->center);
    append_str(p, " MHz");

    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title("SET FREQUENCY");
    gfx_text(UI_LEFT, 22u, cur, 26u, 1u, UI_DIM, UI_BG);
    gfx_text(UI_LEFT, 96u, "EX: 1455=145.5  18-600M", 26u, 1u, UI_DIM, UI_BG);
    ui_footer("0-9 NUM  MNU OK  BK DEL");
    draw_freq_input(digits, len, 0);
    gfx_wait_release();

    for (;;) {
        if (scope_read_reg(0x30u) & TX_ON) return 0u;
        h9_delay(2u);
        unsigned key = h9_key_ramp(&st->keys, h9_key(), SCOPE_TICK, 0u);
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

static void finish_sweep(struct scope_state *st)
{
    st->peak_db_val = st->sweep_peak_db;
    st->peak_bin = st->sweep_peak_bin;
    st->sweep_peak_db = 0u;
    st->sweep_count++;

    unsigned min_db = 255u, max_db = 0u;
    for (unsigned b = 0; b < BINS; ++b) {
        unsigned v = st->cur_db[b];
        if (v && v < min_db) min_db = v;
        if (v > max_db) max_db = v;
        if ((st->sweep_count % 6u) == 0u && st->peak_db[b] > v)
            st->peak_db[b]--;
    }
    if (min_db <= max_db) {
        unsigned old_floor = st->floor_db;
        unsigned old_span = st->span_db;
        unsigned target_floor = min_db > 2u ? (min_db - 2u) : 0u;
        if (!st->floor_db || target_floor < st->floor_db)
            st->floor_db = target_floor;
        else if (target_floor > st->floor_db)
            st->floor_db++;
        unsigned span = (max_db > st->floor_db) ? (max_db - st->floor_db + 6u) : MIN_SPAN_DB;
        if (span < MIN_SPAN_DB) span = MIN_SPAN_DB;
        st->span_db = span;
        if (st->floor_db != old_floor || st->span_db != old_span || (st->sweep_count % 6u) == 0u)
            draw_full_plot(st);
    }
    draw_header(st);
}

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)api;
    (void)self;

    if (scope_read_reg(0x30u) & TX_ON) return 0;

    struct saved_radio saved;
    capture_radio(&saved);

    struct scope_state st;
    memset(&st, 0, sizeof st);
    st.center = (saved.frequency >= MIN_RX && saved.frequency <= MAX_RX) ? saved.frequency : 14500000u;
    st.am_mode = (saved.mod == 1u) ? 1u : 0u;
    st.step_idx = 2u; /* 25 kHz */
    st.cursor = BINS / 2u;
    st.peak_bin = st.cursor;
    st.sweep_peak_bin = st.cursor;
    st.span_db = MIN_SPAN_DB;
    st.units_per_ms = calibrate_ms();

    enter_scan_band(&st);

    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title("BAND SCOPE");
    draw_header(&st);
    draw_full_plot(&st);
    ui_footer("MNU RX 1AM 5PK 4/6 9FRQ");
    gfx_wait_release();

    uint32_t settle = st.units_per_ms * 2u + (st.units_per_ms >> 1); /* ~2.5 ms */

    for (;;) {
        if (scope_read_reg(0x30u) & TX_ON) break;

        if (!st.listening) {
            enter_scan_band(&st);
            uint32_t f = bin_freq(st.center, st.step_idx, st.bin);
            if (st.use_stock) {
                tune_stock(f, st.am_mode);
                scope_write_reg(0x30u, st.rx_reg30);
                h9_delay(5u);
            } else {
                tune_raw(f, st.rx_reg30, settle);
            }
            unsigned db = read_db();
            st.cur_db[st.bin] = (uint8_t)db;
            if (db > st.peak_db[st.bin]) st.peak_db[st.bin] = (uint8_t)db;
            if (!st.floor_db) st.floor_db = db > 2u ? (db - 2u) : 1u;
            if (db >= st.sweep_peak_db) {
                st.sweep_peak_db = db;
                st.sweep_peak_bin = st.bin;
            }
            draw_bin(&st, st.bin);
            st.bin++;
            if (st.bin >= BINS) {
                st.bin = 0u;
                finish_sweep(&st);
            }
            if (st.use_stock || (st.bin & 1u) == 0u) h9_delay(2u);
        } else {
            h9_delay(2u);
            if ((uint32_t)(SCOPE_TICK - st.rx_draw_tick) >= 10u) {
                st.rx_draw_tick = SCOPE_TICK;
                st.rx_db = read_db();
                st.cur_db[st.cursor] = (uint8_t)st.rx_db;
                if (st.rx_db > st.peak_db[st.cursor]) st.peak_db[st.cursor] = (uint8_t)st.rx_db;
                draw_bin(&st, st.cursor);
                draw_header(&st);
            }
        }

        unsigned key = h9_key_ramp(&st.keys, h9_key(), SCOPE_TICK, 1u);
        if (!key) continue;
        if (key == H9_KEY_BACK) break;

        if (key == H9_KEY_MENU) {
            if (st.listening) {
                st.listening = 0u;
                set_audio(0u, st.rx_reg30, st.am_mode);
                st.band_init = 0u;
                st.bin = 0u;
            } else {
                start_listen(&st);
            }
            draw_header(&st);
        } else if (key == KEY_1) {
            st.am_mode ^= 1u;
            st.band_init = 0u;
            if (st.listening) start_listen(&st);
            draw_header(&st);
        } else if (key == KEY_5) {
            unsigned old_cur = st.cursor;
            st.cursor = st.peak_bin;
            draw_bin(&st, old_cur);
            draw_bin(&st, st.cursor);
            start_listen(&st);
            draw_header(&st);
        } else if (key == H9_KEY_UP || key == H9_KEY_DOWN) {
            unsigned old_cur = st.cursor;
            if (key == H9_KEY_UP && st.cursor + 1u < BINS) st.cursor++;
            else if (key == H9_KEY_DOWN && st.cursor > 0u) st.cursor--;
            draw_bin(&st, old_cur);
            draw_bin(&st, st.cursor);
            if (st.listening) {
                tune_stock(bin_freq(st.center, st.step_idx, st.cursor), st.am_mode);
                set_audio(1u, st.rx_reg30 ? st.rx_reg30 : 0xBDF5u, st.am_mode);
                h9_delay(5u);
                st.rx_db = read_db();
            }
            draw_header(&st);
        } else if (key == KEY_4 || key == KEY_6) {
            if (key == KEY_4 && st.step_idx > 0u) st.step_idx--;
            else if (key == KEY_6 && st.step_idx + 1u < (sizeof steps_10hz / sizeof *steps_10hz)) st.step_idx++;
            clear_peaks(&st);
            st.bin = 0u;
            if (st.listening) start_listen(&st);
            draw_full_plot(&st);
            draw_header(&st);
        } else if (key == KEY_2 || key == KEY_8) {
            uint32_t shift = steps_10hz[st.step_idx] * (BINS / 2u);
            if (key == KEY_2) {
                st.center = (st.center + shift <= MAX_RX) ? (st.center + shift) : MAX_RX;
            } else {
                st.center = (st.center >= MIN_RX + shift) ? (st.center - shift) : MIN_RX;
            }
            clear_peaks(&st);
            st.bin = 0u;
            st.band_init = 0u;
            if (st.listening) start_listen(&st);
            draw_full_plot(&st);
            draw_header(&st);
        } else if (key == KEY_7) {
            st.use_stock ^= 1u;
            clear_peaks(&st);
            st.bin = 0u;
            st.band_init = 0u;
            draw_full_plot(&st);
            draw_header(&st);
        } else if (key == KEY_9 || key == KEY_HASH) {
            uint32_t nf = enter_frequency(&st);
            if (nf) {
                st.center = nf;
                st.cursor = BINS / 2u;
                clear_peaks(&st);
                st.bin = 0u;
                st.band_init = 0u;
            }
            gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
            ui_title("BAND SCOPE");
            draw_full_plot(&st);
            ui_footer("MNU RX 1AM 5PK 4/6 9FRQ");
            if (st.listening) start_listen(&st);
            draw_header(&st);
        } else if (key == KEY_0) {
            clear_peaks(&st);
            st.bin = 0u;
            draw_full_plot(&st);
            draw_header(&st);
        }
    }

    restore_radio(&saved);
    gfx_wait_release();
    return 0;
}
