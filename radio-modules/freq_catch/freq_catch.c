/* FREQ CATCH: Near-field frequency counter and CTCSS/DCS decoder for TD-H9.
 * Read-only against radio memory/VFO; linked at 0x29F00 using API 5 helpers. */
#include <stdint.h>
#include "app_theme.h"
#include "h9mod.h"
#include "key_ramp.h"

void *memset(void *dst, int value, unsigned n);

unsigned catch_read_reg(unsigned reg);
void catch_write_reg(unsigned reg, unsigned value);
void catch_retune(void);
void catch_filter(unsigned frequency);
void catch_internal_spk(unsigned enabled);
void catch_speaker(unsigned on);
void catch_wake(void);
#define catch_refresh() ((void (*)(unsigned))0x01E58E3Eu)(0u)

#define CATCH_TICK      (*(const volatile uint32_t *)0x1D8B0u)
#define CATCH_MOD       (*(volatile uint8_t *)(0x11AD0u + 37u))
#define CATCH_FREQ      (*(volatile uint32_t *)(0x11AD0u + 0x1BCu))
#define CATCH_BAND      (*(volatile uint8_t *)(0x11AD0u + 0x10CDu))
#define CATCH_RF_ASLEEP (*(const volatile uint8_t *)0x11B01u)
#define CATCH_SPK_STATE (*(const volatile uint8_t *)0x11B4Du)
#define CATCH_BT_SPK    (*(const volatile uint8_t *)(0xC0F0u + 204u))
#define CATCH_GPIO_OUT (*(volatile uint32_t *)0x1E5000u)
#define CATCH_GPIO_DIR (*(volatile uint32_t *)0x1E5008u)

enum {
    TX_ON = 0x4000u,
    TONE_NONE = 0xFFFFu,
    MIN_RX = 1800000u,
    MAX_RX = 60000000u,
    HIST_MAX = 6u,
    SHOW_HIST = 3u,
    METER_X = 3u,
    METER_Y = 67u,
    METER_W = 154u,
    METER_H = 4u
};

enum {
    KEY_0 = 2, KEY_1 = 3, KEY_2 = 4, KEY_3 = 5, KEY_4 = 6,
    KEY_5 = 7, KEY_6 = 8, KEY_7 = 9, KEY_8 = 10, KEY_9 = 11, KEY_HASH = 20
};

enum {
    MODE_CATCH = 0,
    MODE_TONE = 1
};

enum {
    BAND_ALL = 0,
    BAND_VHF = 1,
    BAND_UHF = 2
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

static const uint32_t snap_vals[] = { 0u, 625u, 1250u, 2500u };
static const char *const snap_labels[] = { "RAW ", "6.25", "12.5", "25K " };

static const uint32_t step_vals[] = { 625u, 1250u, 2500u, 5000u };
static const char *const step_labels[] = { "6.25K", "12.5K", "25K  ", "50K  " };

static const char *const band_labels[] = { "ALL ", "VHF ", "UHF " };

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

struct catch_entry {
    uint32_t freq;
    uint16_t tone;
    uint8_t rssi_db;
    uint8_t pad;
};

struct catch_state {
    uint32_t vfo_freq;
    uint32_t freq;
    uint32_t prev_freq;
    uint32_t next_poll;
    uint32_t filter_tick;
    uint32_t draw_tick;
    uint16_t tone;
    uint16_t prev_tone;
    unsigned mode;
    unsigned band_mode;
    unsigned snap_idx;
    unsigned step_idx;
    unsigned locked;
    unsigned rx_on;
    unsigned filter_uhf;
    unsigned rssi_db;
    unsigned hist_count;
    unsigned hist_sel;
    struct h9_key_ramp keys;
    struct catch_entry hist[HIST_MAX];
};

static void set_audio(unsigned on)
{
    if (on) {
        catch_write_reg(0x47u, 0x6140u);
        catch_write_reg(0x30u, 0xBFF5u);
        CATCH_GPIO_DIR &= ~8u;
        CATCH_GPIO_OUT |= 8u;
        catch_speaker(1u);
        catch_internal_spk(1u);
    } else {
        catch_write_reg(0x30u, 0xBDF5u);
        CATCH_GPIO_OUT &= ~8u;
        catch_speaker(0u);
        catch_internal_spk(0u);
    }
}

static void tune_stock(uint32_t freq, unsigned am_mode)
{
    if (freq < MIN_RX) freq = MIN_RX;
    if (freq > MAX_RX) freq = MAX_RX;
    if (CATCH_RF_ASLEEP) catch_wake();
    CATCH_MOD = (uint8_t)(am_mode ? 1u : 0u);
    CATCH_FREQ = freq;
    CATCH_BAND = (uint8_t)(freq > 29999999u);
    catch_retune();
    catch_filter(freq);
}

static unsigned read_db(void)
{
    unsigned sum = 0u;
    for (unsigned i = 0u; i < 4u; ++i)
        sum += catch_read_reg(0x67u) & 0x1FFu;
    unsigned db = (sum >> 2) >> 1;
    if (db > 255u) db = 255u;
    return db;
}

static void capture_radio(struct saved_radio *s)
{
    if (CATCH_RF_ASLEEP) catch_wake();
    s->frequency = CATCH_FREQ;
    s->mod = CATCH_MOD;
    s->band = CATCH_BAND;
    s->bt_spk = CATCH_BT_SPK;
    s->spk = CATCH_SPK_STATE & 1u;
    s->gpio_out = CATCH_GPIO_OUT & 8u;
    s->gpio_dir = CATCH_GPIO_DIR & 8u;
    for (unsigned i = 0u; i < sizeof preserved_regs; ++i)
        s->regs[i] = (uint16_t)catch_read_reg(preserved_regs[i]);
}

static void restore_radio(const struct saved_radio *s)
{
    set_audio(0u);
    catch_write_reg(0x32u, 0x0244u); /* stop frequency counter before restoring synth */
    while (catch_read_reg(0x30u) & TX_ON) h9_delay(10u);
    CATCH_MOD = s->mod;
    CATCH_FREQ = s->frequency;
    CATCH_BAND = s->band;
    catch_refresh();
    catch_retune();
    catch_filter(s->frequency);
    for (unsigned i = 0u; i < sizeof preserved_regs; ++i)
        catch_write_reg(preserved_regs[i], s->regs[i]);
    catch_internal_spk(s->bt_spk);
    catch_speaker(s->spk);
    CATCH_GPIO_OUT = (CATCH_GPIO_OUT & ~8u) | s->gpio_out;
    CATCH_GPIO_DIR = (CATCH_GPIO_DIR & ~8u) | s->gpio_dir;
}

static uint16_t decode_ctcss(unsigned raw)
{
    if (raw & 0x8000u) return TONE_NONE;
    unsigned tone10 = ((raw & 0x1FFFu) * 10000u) / 2064u;
    uint16_t best = TONE_NONE;
    unsigned err = 6u;
    for (unsigned i = 0u; i < (sizeof ctcss / sizeof *ctcss); ++i) {
        unsigned delta = tone10 > ctcss[i] ? tone10 - ctcss[i] : ctcss[i] - tone10;
        if (delta < err) {
            err = delta;
            best = ctcss[i];
        }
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
    unsigned original = ((high & 0x7FFu) << 12) | (low & 0xFFFu);
    if (!original || original == 0x7FFFFFu) return TONE_NONE;
    unsigned best = TONE_NONE;
    for (unsigned reverse = 0u; reverse < 2u; ++reverse) {
        unsigned word = reverse ? (original ^ 0x7FFFFFu) : original;
        for (unsigned rot = 0u; rot < 23u; ++rot) {
            if ((word & 0xE00u) == 0x800u) {
                for (unsigned i = 0u; i < (sizeof dcs / sizeof *dcs); ++i) {
                    if (dcs_word(dcs[i]) == word) {
                        unsigned code = dcs[i] | (reverse ? 0xC000u : 0x8000u);
                        if (code < best) best = code;
                    }
                }
            }
            word = (word >> 1) | ((word & 1u) << 22);
        }
    }
    return (uint16_t)best;
}

static uint16_t observed_tone(void)
{
    (void)catch_read_reg(0x0Cu);
    unsigned high = catch_read_reg(0x69u);
    uint16_t t = decode_dcs(high, catch_read_reg(0x6Au));
    return (t != TONE_NONE) ? t : decode_ctcss(catch_read_reg(0x68u));
}

static uint32_t snap_freq(uint32_t freq, unsigned snap_idx)
{
    uint32_t step = snap_vals[snap_idx];
    if (!step) return freq;
    uint32_t snapped = ((freq + (step >> 1)) / step) * step;
    if (snapped < MIN_RX) snapped = MIN_RX;
    if (snapped > MAX_RX) snapped = MAX_RX;
    return snapped;
}

static void start_counter(struct catch_state *st)
{
    if (CATCH_RF_ASLEEP) catch_wake();
    set_audio(0u);
    st->locked = 0u;
    st->tone = TONE_NONE;
    st->prev_freq = 0u;
    st->prev_tone = TONE_NONE;
    if (st->band_mode == BAND_VHF) st->filter_uhf = 0u;
    else if (st->band_mode == BAND_UHF) st->filter_uhf = 1u;
    catch_write_reg(0x70u, 0u);
    catch_write_reg(0x58u, 0u);
    catch_filter(st->filter_uhf ? 43500000u : 14500000u);
    catch_write_reg(0x32u, 0x0245u);
    st->filter_tick = CATCH_TICK;
    st->next_poll = CATCH_TICK + 25u;
}

static void begin_tone_rx(struct catch_state *st, uint32_t freq)
{
    st->freq = freq;
    catch_write_reg(0x32u, 0x0244u);
    tune_stock(freq, 0u);
    catch_write_reg(0x51u, 0x0300u);
    catch_write_reg(0x37u, 0x1F0Fu);
    catch_write_reg(0x30u, 0u);
    set_audio(st->rx_on);
    st->tone = TONE_NONE;
    st->prev_tone = TONE_NONE;
    st->next_poll = CATCH_TICK + 25u;
}

static void record_history(struct catch_state *st, uint32_t freq, uint16_t tone, unsigned db)
{
    int found = -1;
    for (unsigned i = 0u; i < st->hist_count; ++i) {
        if (st->hist[i].freq == freq) {
            found = (int)i;
            break;
        }
    }
    struct catch_entry e;
    e.freq = freq;
    e.tone = (tone != TONE_NONE) ? tone : ((found >= 0) ? st->hist[found].tone : TONE_NONE);
    e.rssi_db = (uint8_t)db;
    e.pad = 0u;
    if (found >= 0) {
        for (unsigned i = (unsigned)found; i > 0u; --i)
            st->hist[i] = st->hist[i - 1u];
        st->hist[0] = e;
    } else {
        unsigned limit = st->hist_count < HIST_MAX ? st->hist_count : (HIST_MAX - 1u);
        for (unsigned i = limit; i > 0u; --i)
            st->hist[i] = st->hist[i - 1u];
        st->hist[0] = e;
        if (st->hist_count < HIST_MAX) st->hist_count++;
    }
    st->hist_sel = 0u;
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
    unsigned n = 0u;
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
    return append_str(out, "dB");
}

static char *append_tone_short(char *out, uint16_t tone)
{
    if (tone == TONE_NONE) return append_str(out, "NO SUB");
    if (tone & 0x8000u) {
        *out++ = 'D';
        *out++ = (char)('0' + ((tone >> 8) & 7u));
        *out++ = (char)('0' + ((tone >> 4) & 7u));
        *out++ = (char)('0' + (tone & 7u));
        *out++ = (tone & 0x4000u) ? 'I' : 'N';
        *out = 0;
        return out;
    }
    out = append_num(out, tone / 10u, 1u);
    *out++ = '.';
    *out++ = (char)('0' + (tone % 10u));
    return append_str(out, "Hz");
}

static void pad_buf(char *buf, char *end, unsigned width)
{
    unsigned len = (unsigned)(end - buf);
    while (len < width) buf[len++] = ' ';
    buf[width] = 0;
}

static void draw_screen(const struct catch_state *st)
{
    char buf[30];
    char *p;

    /* Header right badge (9 chars at x=103) */
    if (st->mode == MODE_TONE) {
        p = append_str(buf, "TONE FM  ");
    } else {
        p = append_str(buf, band_labels[st->band_mode]);
        *p++ = ' ';
        p = append_str(p, snap_labels[st->snap_idx]);
    }
    pad_buf(buf, p, 9u);
    gfx_text(103u, UI_TITLE_Y, buf, 9u, 1u,
             (st->mode == MODE_TONE) ? UI_ACCENT : UI_HINT, UI_BG);

    /* Large Frequency (x=3, y=19, 9 cells @ 2x) */
    unsigned has_freq = (st->mode == MODE_TONE || st->locked);
    if (has_freq) {
        p = append_freq(buf, st->freq);
        pad_buf(buf, p, 9u);
        gfx_text(UI_LEFT, 19u, buf, 9u, 2u, st->locked ? UI_OK : UI_TEXT, UI_BG);
    } else {
        gfx_text(UI_LEFT, 19u, "---.-----", 9u, 2u, UI_DIM, UI_BG);
    }

    /* Right status column (x=116) */
    if (has_freq) {
        gfx_text(116u, 19u, "MHz  ", 5u, 1u, UI_DIM, UI_BG);
        gfx_text(116u, 28u, st->locked ? "LOCK " : "TONE ", 5u, 1u,
                 st->locked ? UI_OK : UI_ACCENT, UI_BG);
    } else {
        gfx_text(116u, 19u, st->filter_uhf ? "UHF  " : "VHF  ", 5u, 1u, UI_HINT, UI_BG);
        gfx_text(116u, 28u, "FIND ", 5u, 1u, UI_ACCENT, UI_BG);
    }

    /* Large Sub-Tone (x=3, y=38, 9 cells @ 2x) */
    if (!has_freq) {
        gfx_text(UI_LEFT, 38u, "---      ", 9u, 2u, UI_DIM, UI_BG);
        gfx_text(116u, 38u, "SUB  ", 5u, 1u, UI_DIM, UI_BG);
    } else if (st->tone != TONE_NONE) {
        if (st->tone & 0x8000u) {
            p = append_tone_short(buf, st->tone);
            pad_buf(buf, p, 9u);
            gfx_text(UI_LEFT, 38u, buf, 9u, 2u, UI_ACCENT, UI_BG);
            gfx_text(116u, 38u, (st->tone & 0x4000u) ? "DCS-I" : "DCS-N", 5u, 1u, UI_ACCENT, UI_BG);
        } else {
            p = append_num(buf, st->tone / 10u, 1u);
            *p++ = '.';
            *p++ = (char)('0' + (st->tone % 10u));
            p = append_str(p, " Hz");
            pad_buf(buf, p, 9u);
            gfx_text(UI_LEFT, 38u, buf, 9u, 2u, UI_OK, UI_BG);
            gfx_text(116u, 38u, "CTCSS", 5u, 1u, UI_OK, UI_BG);
        }
    } else {
        gfx_text(UI_LEFT, 38u, "SEARCH...", 9u, 2u, UI_HINT, UI_BG);
        gfx_text(116u, 38u, "WAIT ", 5u, 1u, UI_DIM, UI_BG);
    }

    gfx_text(116u, 47u, (has_freq && st->rx_on) ? "RX ON" : "MUTE ", 5u, 1u,
             (has_freq && st->rx_on) ? UI_OK : UI_DIM, UI_BG);

    /* Info line (y=57) */
    p = append_str(buf, "SIG ");
    p = append_dbm(p, st->rssi_db);
    p = append_str(p, "  SNP:");
    p = append_str(p, snap_labels[st->snap_idx]);
    *p++ = ' ';
    p = append_str(p, step_labels[st->step_idx]);
    pad_buf(buf, p, 26u);
    gfx_text(UI_LEFT, 57u, buf, 26u, 1u, UI_TEXT, UI_BG);

    /* RSSI bar (y=67..70) mapping db in 20..120 (-140..-40 dBm) */
    unsigned bar_w = 0u;
    if (st->rssi_db > 20u) {
        bar_w = ((st->rssi_db - 20u) * METER_W) / 100u;
        if (bar_w > METER_W) bar_w = METER_W;
    }
    gfx_fill(METER_X, METER_Y, METER_W, METER_H, 0x1082u);
    if (bar_w) {
        uint16_t bcol = (st->rssi_db >= 70u) ? UI_OK : 0x05FFu;
        gfx_fill(METER_X, METER_Y, bar_w, METER_H, bcol);
    }

    /* History list (y=75, 84, 93) */
    if (st->hist_count == 0u) {
        gfx_text(UI_LEFT, 75u, "KEY NEARBY RADIO TO CATCH ", 26u, 1u, UI_DIM, UI_BG);
        gfx_text(UI_LEFT, 84u, "1 MODE  2 BAND  7 SNAP    ", 26u, 1u, UI_DIM, UI_BG);
        gfx_text(UI_LEFT, 93u, "                          ", 26u, 1u, UI_DIM, UI_BG);
    } else {
        for (unsigned i = 0u; i < SHOW_HIST; ++i) {
            unsigned y = 75u + i * 9u;
            if (i < st->hist_count) {
                const struct catch_entry *h = &st->hist[i];
                p = append_num(buf, i + 1u, 1u);
                *p++ = ' ';
                p = append_freq(p, h->freq);
                *p++ = ' ';
                p = append_tone_short(p, h->tone);
                *p++ = ' ';
                p = append_dbm(p, h->rssi_db);
                pad_buf(buf, p, 26u);
                uint16_t hcol = (i == st->hist_sel && has_freq) ? UI_OK : UI_DIM;
                gfx_text(UI_LEFT, y, buf, 26u, 1u, hcol, UI_BG);
            } else {
                gfx_text(UI_LEFT, y, "                          ", 26u, 1u, UI_DIM, UI_BG);
            }
        }
    }

    /* Context hint row (y=105) */
    gfx_text(UI_LEFT, 105u, "0 RSCN 1MOD 2BND 7SNP 5HS ", 26u, 1u, UI_DIM, UI_BG);
}

static void draw_static_chrome(const struct catch_state *st)
{
    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title("FREQ CATCH");
    gfx_fill(0u, 16u, H9_WIDTH, 1u, UI_RULE);
    gfx_fill(0u, 73u, H9_WIDTH, 1u, UI_RULE);
    ui_footer("MNU RX  U/D FRQ  9FRQ 8CL");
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

static uint32_t enter_frequency(struct catch_state *st, uint32_t cur_val)
{
    set_audio(0u);
    catch_write_reg(0x32u, 0x0244u);

    char digits[8];
    unsigned len = 0u;
    char cur[28];
    char *p = append_str(cur, "CUR ");
    p = append_freq(p, cur_val ? cur_val : st->vfo_freq);
    append_str(p, " MHz");

    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title("SET FREQUENCY");
    gfx_text(UI_LEFT, 22u, cur, 26u, 1u, UI_DIM, UI_BG);
    gfx_text(UI_LEFT, 96u, "EX: 4460=446.0  18-600M", 26u, 1u, UI_DIM, UI_BG);
    ui_footer("0-9 NUM  MNU OK  BK DEL");
    draw_freq_input(digits, len, 0);
    gfx_wait_release();

    for (;;) {
        if (catch_read_reg(0x30u) & TX_ON) return 0u;
        h9_delay(2u);
        unsigned key = h9_key_ramp(&st->keys, h9_key(), CATCH_TICK, 0u);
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

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)api;
    (void)self;

    if (catch_read_reg(0x30u) & TX_ON) return 0;

    struct saved_radio saved;
    capture_radio(&saved);

    struct catch_state st;
    memset(&st, 0, sizeof st);
    st.vfo_freq = (saved.frequency >= MIN_RX && saved.frequency <= MAX_RX) ? saved.frequency : 14500000u;
    st.tone = TONE_NONE;
    st.prev_tone = TONE_NONE;
    st.mode = MODE_CATCH;
    st.band_mode = BAND_ALL;
    st.snap_idx = 0u; /* RAW */
    st.step_idx = 1u; /* 12.5K */
    st.rx_on = 1u;

    start_counter(&st);
    st.rssi_db = read_db();
    st.draw_tick = CATCH_TICK;

    draw_static_chrome(&st);
    gfx_wait_release();

    for (;;) {
        if (catch_read_reg(0x30u) & TX_ON) break;
        h9_delay(2u);

        if ((int32_t)(CATCH_TICK - st.next_poll) >= 0) {
            st.next_poll = CATCH_TICK + 10u;
            if (st.mode == MODE_CATCH && !st.locked) {
                unsigned upper = catch_read_reg(0x0Du);
                if (!(upper & 0x8000u)) {
                    uint32_t cand = ((upper & 0x07FFu) << 16) | (catch_read_reg(0x0Eu) & 0xFFFFu);
                    catch_write_reg(0x32u, 0x0244u);
                    unsigned in_band = (cand >= MIN_RX && cand <= MAX_RX);
                    if (in_band && st.band_mode == BAND_VHF && cand > 29999999u) in_band = 0u;
                    if (in_band && st.band_mode == BAND_UHF && cand <= 29999999u) in_band = 0u;

                    if (in_band) {
                        uint32_t delta = (cand > st.prev_freq) ? (cand - st.prev_freq) : (st.prev_freq - cand);
                        if (st.prev_freq && delta <= 10u) {
                            st.freq = snap_freq(cand, st.snap_idx);
                            st.locked = 1u;
                            begin_tone_rx(&st, st.freq);
                            h9_delay(3u);
                            st.rssi_db = read_db();
                            record_history(&st, st.freq, TONE_NONE, st.rssi_db);
                            st.draw_tick = CATCH_TICK;
                            draw_screen(&st);
                        } else {
                            st.prev_freq = cand;
                        }
                    } else {
                        st.prev_freq = 0u;
                    }
                    if (!st.locked)
                        catch_write_reg(0x32u, 0x0245u);
                }
                if (!st.locked && st.band_mode == BAND_ALL &&
                    (uint32_t)(CATCH_TICK - st.filter_tick) >= 150u) {
                    st.filter_uhf ^= 1u;
                    st.filter_tick = CATCH_TICK;
                    catch_filter(st.filter_uhf ? 43500000u : 14500000u);
                }
            } else if (st.tone == TONE_NONE) {
                uint16_t cand_tone = observed_tone();
                if (cand_tone != TONE_NONE && cand_tone == st.prev_tone) {
                    st.tone = cand_tone;
                    if (st.hist_count && st.hist[0].freq == st.freq)
                        st.hist[0].tone = cand_tone;
                    st.draw_tick = CATCH_TICK;
                    draw_screen(&st);
                } else {
                    st.prev_tone = cand_tone;
                }
            }
        }

        if ((uint32_t)(CATCH_TICK - st.draw_tick) >= 15u) {
            st.draw_tick = CATCH_TICK;
            st.rssi_db = read_db();
            draw_screen(&st);
        }

        unsigned key = h9_key_ramp(&st.keys, h9_key(), CATCH_TICK, 1u);
        if (!key) continue;
        if (key == H9_KEY_BACK) break;

        if (key == H9_KEY_MENU) {
            st.rx_on ^= 1u;
            if (st.locked || st.mode == MODE_TONE)
                set_audio(st.rx_on);
            draw_screen(&st);
        } else if (key == KEY_0) {
            if (st.mode == MODE_CATCH)
                start_counter(&st);
            else
                begin_tone_rx(&st, st.freq ? st.freq : st.vfo_freq);
            st.rssi_db = read_db();
            draw_screen(&st);
        } else if (key == KEY_1) {
            if (st.mode == MODE_CATCH) {
                st.mode = MODE_TONE;
                st.locked = 0u;
                begin_tone_rx(&st, st.freq ? st.freq : st.vfo_freq);
            } else {
                st.mode = MODE_CATCH;
                start_counter(&st);
            }
            st.rssi_db = read_db();
            draw_screen(&st);
        } else if (key == KEY_2) {
            st.band_mode = (st.band_mode + 1u) % 3u;
            if (st.mode == MODE_CATCH && !st.locked)
                start_counter(&st);
            draw_screen(&st);
        } else if (key == KEY_4 || key == KEY_6) {
            if (key == KEY_4 && st.step_idx > 0u) st.step_idx--;
            else if (key == KEY_6 && st.step_idx + 1u < (sizeof step_vals / sizeof *step_vals)) st.step_idx++;
            draw_screen(&st);
        } else if (key == H9_KEY_UP || key == H9_KEY_DOWN) {
            if (st.locked || st.mode == MODE_TONE) {
                uint32_t step = step_vals[st.step_idx];
                uint32_t nf = st.freq ? st.freq : st.vfo_freq;
                if (key == H9_KEY_UP)
                    nf = (nf + step <= MAX_RX) ? (nf + step) : MAX_RX;
                else
                    nf = (nf >= MIN_RX + step) ? (nf - step) : MIN_RX;
                begin_tone_rx(&st, nf);
                h9_delay(3u);
                st.rssi_db = read_db();
                draw_screen(&st);
            }
        } else if (key == KEY_5) {
            if (st.hist_count > 0u) {
                if (st.locked || st.mode == MODE_TONE)
                    st.hist_sel = (st.hist_sel + 1u) % st.hist_count;
                else
                    st.hist_sel = 0u;
                const struct catch_entry *h = &st.hist[st.hist_sel];
                uint16_t saved_tone = h->tone;
                st.locked = 1u;
                begin_tone_rx(&st, h->freq);
                if (saved_tone != TONE_NONE) st.tone = saved_tone;
                h9_delay(3u);
                st.rssi_db = read_db();
                draw_screen(&st);
            }
        } else if (key == KEY_7) {
            st.snap_idx = (st.snap_idx + 1u) % (sizeof snap_vals / sizeof *snap_vals);
            draw_screen(&st);
        } else if (key == KEY_8) {
            st.hist_count = 0u;
            st.hist_sel = 0u;
            draw_screen(&st);
        } else if (key == KEY_9 || key == KEY_HASH) {
            uint32_t nf = enter_frequency(&st, st.freq);
            if (nf) {
                st.mode = MODE_TONE;
                st.locked = 0u;
                begin_tone_rx(&st, nf);
                h9_delay(3u);
                st.rssi_db = read_db();
            } else {
                if (st.mode == MODE_CATCH && !st.locked)
                    start_counter(&st);
                else
                    begin_tone_rx(&st, st.freq ? st.freq : st.vfo_freq);
            }
            draw_static_chrome(&st);
        }
    }

    restore_radio(&saved);
    gfx_wait_release();
    return 0;
}
