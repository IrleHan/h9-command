/* Shared helpers for the 4-module English APRS Hub. Linked per-module with
 * HUB_WITH_RING / HUB_WITH_GEO / HUB_WITH_EDIT feature gates to fit 6624 B. */
#include "aprs_hub.h"

void *memset(void *dst, int value, unsigned n);

_Static_assert(sizeof(struct aprs_hub) <= APRS_HUB_SLOT, "aprs_hub exceeds 0x600 shared slot");

#ifdef HUB_WITH_HOME
static const uint8_t preserved_regs[] = {
    0x13, 0x30, 0x31, 0x32, 0x37, 0x38, 0x39, 0x43, 0x47, 0x48, 0x4A, 0x50, 0x51, 0x58, 0x70
};
#endif

#ifdef HUB_WITH_META
static const char SYMS[5] = { '[', '>', 'b', '-', ';' };
static const char *const SYM_NAMES[5] = { "HT   [", "CAR  >", "BIKE b", "HOME -", "CAMP ;" };
static const char *const PATHS[4] = { "WIDE1-1", "WIDE1-1,WIDE2-1", "ARISS", "DIRECT" };

char hub_symbol_char(unsigned idx) { return SYMS[idx < 5u ? idx : 0u]; }
const char *hub_symbol_name(unsigned idx) { return SYM_NAMES[idx < 5u ? idx : 0u]; }
const char *hub_path_str(unsigned idx) { return PATHS[idx < 4u ? idx : 0u]; }

int hub_tx_allowed(uint32_t f)
{
    return (f >= 14400000u && f <= 14800000u) || (f >= 43000000u && f <= 44000000u);
}
#endif

__attribute__((noinline))
char *hub_str(char *out, const char *s)
{
    while (*s) *out++ = *s++;
    *out = 0;
    return out;
}

__attribute__((noinline))
char *hub_num(char *out, unsigned v, unsigned width)
{
    char rev[10];
    unsigned n = 0u;
    do { rev[n++] = (char)('0' + (v % 10u)); v /= 10u; } while (v);
    while (n < width) rev[n++] = '0';
    while (n) *out++ = rev[--n];
    *out = 0;
    return out;
}

#ifdef HUB_WITH_FRQSTR
char *hub_freq_str(char *out, uint32_t f10)
{
    out = hub_num(out, (unsigned)(f10 / 100000u), 1u);
    *out++ = '.';
    return hub_num(out, (unsigned)(f10 % 100000u), 5u);
}
#endif

char *hub_freq_short(char *out, uint32_t f10)
{
    out = hub_num(out, (unsigned)(f10 / 100000u), 1u);
    *out++ = '.';
    return hub_num(out, (unsigned)((f10 % 100000u) / 100u), 3u);
}

void hub_pad(char *buf, char *end, unsigned width)
{
    unsigned len = (unsigned)(end - buf);
    while (len < width) buf[len++] = ' ';
    buf[width] = 0;
}

__attribute__((noinline))
void hub_line(unsigned y, const char *text, uint16_t fg, uint16_t bg)
{
    unsigned x = gfx_text(UI_LEFT, y, text, 26u, 1u, fg, bg);
    gfx_fill(0u, y, UI_LEFT, 8u, bg);
    if (x < H9_WIDTH) gfx_fill(x, y, H9_WIDTH - x, 8u, bg);
}

void hub_title(const char *title)
{
    char b[16];
    gfx_fill(0u, 0u, H9_WIDTH, 16u, UI_BG);
    gfx_text(UI_LEFT, 4u, title, 15u, 1u, UI_ACCENT, UI_BG);
    gfx_fill(0u, 16u, H9_WIDTH, 1u, UI_RULE);

    char *p = hub_freq_short(b, H->cfg.freq);
    *p++ = ' ';
    p = hub_num(p, H->rx_count > 999u ? 999u : H->rx_count, 1u);
    *p = 0;
    gfx_text(94u, 1u, b, 11u, 1u, H->rx_flash ? UI_OK : UI_DIM, UI_BG);

    const char *gstr = H->my_fix ? "GPS OK" : H->gps_seen ? "WAIT  " : "NO GPS";
    uint16_t gcol = H->my_fix ? UI_OK : H->gps_seen ? UI_ACCENT : UI_DANGER;
    gfx_text(118u, 9u, gstr, 6u, 1u, gcol, UI_BG);
}

void hub_draw_tabs(unsigned cur)
{
    static const char labels[] = "1RX  2SEND 3FRQ  4CFG     ";
    static const uint8_t off[4] = { 0, 5, 11, 17 };
    static const uint8_t wid[4] = { 3, 5, 4, 4 };
    gfx_fill(0u, UI_FOOT_Y - 1u, H9_WIDTH, H9_HEIGHT - UI_FOOT_Y + 1u, UI_BG);
    gfx_text(UI_LEFT, UI_FOOT_Y, labels, 26u, 1u, UI_HINT, UI_BG);
    if (cur < 4u)
        gfx_text(UI_LEFT + 6u * off[cur], UI_FOOT_Y, labels + off[cur], wid[cur], 1u, UI_BG, UI_ACCENT);
}

#ifdef HUB_WITH_HOME
static void capture_radio(struct saved_radio *s)
{
    if (HUB_RF_ASLEEP) hub_wake();
    s->rx_freq = HUB_RX_FREQ;
    s->tx_freq = HUB_TX_FREQ;
    s->mod = HUB_MOD;
    s->band = HUB_BAND;
    s->shift_mode = HUB_SHIFT_MODE;
    s->skip_reload = HUB_SKIP_RELOAD;
    s->talkaround = HUB_TALKAROUND;
    s->spk = HUB_SPK_STATE & 1u;
    s->bt_spk = HUB_BT_SPK;
    s->gpio_out = HUB_GPIOA_OUT & 8u;
    s->gpio_dir = HUB_GPIOA_DIR & 8u;
    for (unsigned i = 0u; i < sizeof preserved_regs; ++i)
        s->regs[i] = (uint16_t)hub_read_reg(preserved_regs[i]);
    s->saved = 1u;
}
#endif

#ifdef HUB_WITH_TUNE
void hub_set_mon(unsigned on)
{
    if (on) {
        HUB_GPIOA_DIR &= ~8u;
        HUB_GPIOA_OUT |= 8u;
        hub_speaker(1u);
        hub_internal_spk(1u);
    } else {
        HUB_GPIOA_OUT &= ~8u;
        hub_speaker(0u);
        hub_internal_spk(0u);
    }
}

void hub_tune_rx(uint32_t freq, unsigned mon_on)
{
    if (freq < HUB_MIN_RX) freq = HUB_MIN_RX;
    if (freq > HUB_MAX_RX) freq = HUB_MAX_RX;
    if (HUB_RF_ASLEEP) hub_wake();
    HUB_MOD = 0u;
    HUB_RX_FREQ = freq;
    HUB_TX_FREQ = freq;
    HUB_BAND = (uint8_t)(freq > 29999999u);
    hub_retune();
    hub_filter(freq);
    hub_af_select(1u);
    hub_write_reg(0x30u, 0xBFF5u);
    hub_set_mon(mon_on);
}
#endif

#ifdef HUB_WITH_HOME
void hub_exit_radio(void)
{
    if (!H->home.saved) return;
    const struct saved_radio *s = &H->home;
    hub_speaker(0u);
    hub_write_reg(0x30u, 0xBDF5u);
    while (hub_read_reg(0x30u) & HUB_TX_ON) h9_delay(10u);
    HUB_SKIP_RELOAD = s->skip_reload;
    HUB_SHIFT_MODE = s->shift_mode;
    HUB_TALKAROUND = s->talkaround;
    HUB_MOD = s->mod;
    HUB_RX_FREQ = s->rx_freq;
    HUB_TX_FREQ = s->tx_freq;
    HUB_BAND = s->band;
    hub_refresh();
    hub_retune();
    hub_filter(s->rx_freq);
    for (unsigned i = 0u; i < sizeof preserved_regs; ++i)
        hub_write_reg(preserved_regs[i], s->regs[i]);
    hub_internal_spk(s->bt_spk);
    hub_speaker(s->spk);
    HUB_GPIOA_OUT = (HUB_GPIOA_OUT & ~8u) | s->gpio_out;
    HUB_GPIOA_DIR = (HUB_GPIOA_DIR & ~8u) | s->gpio_dir;
    H->home.saved = 0u;
    H->magic = 0u;
}

void hub_cfg_defaults(void)
{
    memset(&H->cfg, 0, sizeof H->cfg);
    unsigned n = 0u;
    for (unsigned i = 0u; i < 6u; ++i) {
        uint8_t c = HUB_MYCALL_MEM[i];
        if (c <= ' ' || c > '~') break;
        H->cfg.call[n++] = (char)c;
    }
    unsigned ssid = HUB_MYCALL_MEM[6];
    if (n && ssid && ssid <= 15u) {
        H->cfg.call[n++] = '-';
        if (ssid >= 10u) { H->cfg.call[n++] = '1'; ssid -= 10u; }
        H->cfg.call[n++] = (char)('0' + ssid);
    }
    H->cfg.call[n] = 0;
    hub_str(H->cfg.comment, "TD-H9 73");
    H->cfg.freq = HUB_DEF_FREQ;
    hub_str(H->cfg.presets[0].name, "HOME");
    hub_str(H->cfg.presets[1].name, "WORK");
    hub_str(H->cfg.presets[2].name, "QTH1");
    hub_str(H->cfg.presets[3].name, "QTH2");
    hub_str(H->cfg.presets[4].name, "FIELD");
}
#endif

int hub_open(void)
{
    int fresh = 0;
#ifdef HUB_WITH_HOME
    if (H->magic != APRS_HUB_MAGIC) {
        memset(H, 0, sizeof *H);
        H->magic = APRS_HUB_MAGIC;
        H->map_zoom = 3u; /* 10 km */
        capture_radio(&H->home);
        hub_cfg_defaults();
        fresh = 1;
    } else if (H->switching) {
        H->switching = 0u;
    } else {
        fresh = 1;
        H->frame_len = 0u;
        H->escape = 0u;
        H->nmea_len = 0u;
        if (!H->home.saved) capture_radio(&H->home);
    }
#else
    if (H->switching) H->switching = 0u;
#endif
    H->keys = (struct h9_key_ramp){0};
    H->ptt_prev = ((HUB_GPIOA_IN & 0x40u) == 0u || HUB_PTT_BYTE == 14u) ? 1u : 0u;
    H->ptt_stable = H->ptt_prev;
    return fresh;
}

int hub_go(const struct h9_api *api, const char *name)
{
    uint8_t head[16];
    char entry[H9_NAME_BYTES + 1];
    api->read(head, api->bundle, sizeof head);
    unsigned count = head[10] | ((unsigned)head[11] << 8);
    entry[H9_NAME_BYTES] = 0;
    for (unsigned i = 1u; i < count && i < 64u; ++i) {
        api->read(entry, api->bundle + H9_BUNDLE_HEADER + H9_BUNDLE_ENTRY * i, H9_NAME_BYTES);
        unsigned k = 0u;
        while (entry[k] && entry[k] == name[k]) ++k;
        if (entry[k] != name[k]) continue;
        volatile struct h9_request *rq = H9_REQUEST;
        for (unsigned j = 0u; j < H9_NAME_BYTES; ++j) rq->name[j] = entry[j];
        rq->magic = H9_REQUEST_MAGIC;
        H->switching = 1u;
        return 1;
    }
    return 0;
}

int hub_handle_tab(const struct h9_api *api, unsigned key, unsigned cur)
{
    if (key == KEY_1 && cur != TAB_RX) return hub_go(api, MOD_RX);
    if (key == KEY_2 && cur != TAB_SEND) return hub_go(api, MOD_TX);
    if (key == KEY_3 && cur != TAB_FRQ) { H->cfg_tab = 0u; H->cfg_action = CFG_OP_UI; return hub_go(api, MOD_CFG); }
    if (key == KEY_4 && cur != TAB_CFG) { H->cfg_tab = 1u; H->cfg_action = CFG_OP_UI; return hub_go(api, MOD_CFG); }
    return 0;
}

#ifdef HUB_WITH_PTT
int hub_ptt_edge(void)
{
    hub_scan_ptt();
    uint8_t now = ((HUB_GPIOA_IN & 0x40u) == 0u || HUB_PTT_BYTE == 14u) ? 1u : 0u;
    int pressed = 0;
    if (now == H->ptt_prev && now != H->ptt_stable) {
        H->ptt_stable = now;
        if (now) pressed = 1;
    }
    H->ptt_prev = now;
    return pressed;
}
#endif

#ifdef HUB_WITH_COORD
static char *fmt_coord_part(char *out, int32_t val, unsigned deg_digits, char pos, char neg)
{
    uint32_t a = (uint32_t)(val < 0 ? -val : val);
    unsigned deg = a / 6000u, rest = a % 6000u;
    if (deg_digits == 3u) *out++ = (char)('0' + deg / 100u);
    *out++ = (char)('0' + (deg / 10u) % 10u);
    *out++ = (char)('0' + deg % 10u);
    *out++ = (char)('0' + rest / 1000u);
    *out++ = (char)('0' + (rest / 100u) % 10u);
    *out++ = '.';
    *out++ = (char)('0' + (rest / 10u) % 10u);
    *out++ = (char)('0' + rest % 10u);
    *out++ = (val < 0) ? neg : pos;
    *out = 0;
    return out;
}

unsigned hub_fmt_coord(char *out, int32_t val, unsigned deg_digits, char pos, char neg)
{
    char *end = fmt_coord_part(out, val, deg_digits, pos, neg);
    return (unsigned)(end - out);
}

void hub_latlon_to_aprs(int32_t lat, int32_t lon, char lat_s[10], char lon_s[10])
{
    fmt_coord_part(lat_s, lat, 2u, 'N', 'S');
    fmt_coord_part(lon_s, lon, 3u, 'E', 'W');
}
#endif

#ifdef HUB_WITH_AGE
char *hub_put_age(char *out, uint32_t heard_tick)
{
    uint32_t secs = (uint32_t)(HUB_TICK - heard_tick) / 100u;
    unsigned mins = (unsigned)(secs / 60u);
    if (mins == 0u) return hub_str(out, "NOW");
    if (mins < 60u) {
        out = hub_num(out, mins, 1u);
        *out++ = 'M';
    } else {
        unsigned hrs = mins / 60u;
        if (hrs > 99u) hrs = 99u;
        out = hub_num(out, hrs, 1u);
        *out++ = 'H';
    }
    *out = 0;
    return out;
}
#endif

#ifdef HUB_WITH_GEO
static const uint16_t COS10[10] = { 1024, 1008, 962, 887, 784, 658, 512, 350, 178, 0 };
static const char *const POINTS[16] = {
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"
};

static unsigned isqrt32(uint32_t v)
{
    uint32_t r = 0u, bit = 1u << 30;
    while (bit > v) bit >>= 2;
    while (bit) {
        if (v >= r + bit) { v -= r + bit; r = (r >> 1) + bit; }
        else r >>= 1;
        bit >>= 2;
    }
    return (unsigned)r;
}

#ifdef HUB_WITH_DEG
static const uint8_t ATAN_LUT[9] = { 0, 7, 14, 21, 27, 32, 37, 41, 45 };

static unsigned atan_octant(uint32_t a, uint32_t b)
{
    if (!b) return 0u;
    while (a > 65535u || b > 65535u) { a >>= 1; b >>= 1; }
    uint32_t ratio = (a * 1024u) / b;
    unsigned idx = (unsigned)(ratio >> 7);
    if (idx >= 8u) return 45u;
    unsigned rem = (unsigned)(ratio & 127u);
    return ATAN_LUT[idx] + (((ATAN_LUT[idx + 1u] - ATAN_LUT[idx]) * rem) >> 7);
}
#endif

void hub_offset(int32_t lat, int32_t lon, int32_t *east, int32_t *north)
{
    int32_t dlon = lon - H->my_lon;
    if (dlon > 1080000) dlon -= 2160000;
    if (dlon < -1080000) dlon += 2160000;
    unsigned alat = (unsigned)(H->my_lat < 0 ? -H->my_lat : H->my_lat) / 6000u;
    if (alat > 89u) alat = 89u;
    int32_t c = (int32_t)COS10[alat / 10u] -
                ((int32_t)COS10[alat / 10u] - (int32_t)COS10[alat / 10u + 1u]) * (int32_t)(alat % 10u) / 10;
    *east = (dlon / 4) * c / 256;
    *north = lat - H->my_lat;
}

int hub_range_bearing(int32_t lat, int32_t lon, unsigned *meters10, unsigned *deg, const char **pt)
{
    if (!H->my_fix) return 0;
    int32_t e, n;
    hub_offset(lat, lon, &e, &n);
    uint32_t ax = (uint32_t)(e < 0 ? -e : e), ay = (uint32_t)(n < 0 ? -n : n);
    uint32_t x = ax, y = ay;
    unsigned shift = 0u;
    while (x > 30000u || y > 30000u) { x >>= 1; y >>= 1; shift++; }
    uint32_t dist_u = ((uint32_t)isqrt32(x * x + y * y)) << shift;
    *meters10 = (dist_u <= 200000u) ? ((dist_u * 1852u) / 1000u) : (((dist_u >> 4) * 1852u) / 62u);

#ifdef HUB_WITH_DEG
    unsigned d;
    if (ax == 0u && ay == 0u) d = 0u;
    else if (ax <= ay) {
        unsigned a = atan_octant(ax, ay);
        if (n >= 0) d = (e >= 0) ? a : (360u - a) % 360u;
        else d = (e >= 0) ? (180u - a) : (180u + a);
    } else {
        unsigned a = atan_octant(ay, ax);
        if (n >= 0) d = (e >= 0) ? (90u - a) : (270u + a);
        else d = (e >= 0) ? (90u + a) : (270u - a);
    }
    *deg = d % 360u;
    *pt = POINTS[((d * 16u + 180u) / 360u) & 15u];
#else
    unsigned sec = (ax * 1024u < ay * 204u) ? 0u :
                   (ax * 1024u < ay * 684u) ? 1u :
                   (ay * 1024u < ax * 204u) ? 4u :
                   (ay * 1024u < ax * 684u) ? 3u : 2u;
    unsigned b = (n >= 0) ? ((e >= 0) ? sec : (16u - sec)) : ((e >= 0) ? (8u - sec) : (8u + sec));
    *deg = 0u;
    *pt = POINTS[b & 15u];
#endif
    return 1;
}

#ifdef HUB_WITH_DIST
char *hub_put_dist(char *out, int32_t lat, int32_t lon)
{
    unsigned m10, deg;
    const char *pt;
    if (!hub_range_bearing(lat, lon, &m10, &deg, &pt)) return hub_str(out, "");
    if (m10 < 100u) {
        out = hub_num(out, m10 * 10u, 1u);
        *out++ = 'm';
    } else if (m10 < 10000u) {
        unsigned t = m10 / 10u;
        out = hub_num(out, t / 10u, 1u);
        *out++ = '.';
        out = hub_num(out, t % 10u, 1u);
        *out++ = 'k';
    } else {
        out = hub_num(out, m10 / 100u, 1u);
        *out++ = 'k';
    }
    *out++ = ' ';
    return hub_str(out, pt);
}
#endif
#endif

#if defined(HUB_WITH_RING) || defined(HUB_WITH_GPS)
static int is_dig(uint8_t c) { return c >= '0' && c <= '9'; }

static int all_dig(const char *s, unsigned n)
{
    for (unsigned i = 0u; i < n; ++i)
        if (!is_dig((uint8_t)s[i])) return 0;
    return 1;
}

static unsigned tenths_str(const char *s)
{
    unsigned v = 0u;
    while (*s >= '0' && *s <= '9') v = v * 10u + (unsigned)(*s++ - '0');
    v *= 10u;
    if (*s == '.' && s[1] >= '0' && s[1] <= '9') v += (unsigned)(s[1] - '0');
    return v;
}

__attribute__((noinline))
static int parse_nmea_deg(const char *s, unsigned dd, char pos, char neg, char h,
                          char *str_out, int32_t *out)
{
    if (!all_dig(s, dd + 2u) || s[dd + 2u] != '.' || !all_dig(s + dd + 3u, 2u) ||
        (h != pos && h != neg))
        return 0;
    for (unsigned i = 0u; i < dd + 5u; ++i) str_out[i] = s[i];
    str_out[dd + 5u] = h;
    str_out[dd + 6u] = 0;
    unsigned deg = 0u;
    for (unsigned i = 0u; i < dd; ++i) deg = deg * 10u + (unsigned)(s[i] - '0');
    unsigned min = (unsigned)(s[dd] - '0') * 10u + (unsigned)(s[dd + 1u] - '0');
    unsigned hun = (unsigned)(s[dd + 3u] - '0') * 10u + (unsigned)(s[dd + 4u] - '0');
    int32_t v = (int32_t)(deg * 6000u + min * 100u + hun);
    *out = (h == neg) ? -v : v;
    return 1;
}

static int apply_gps_pos(const char *la, char ns, const char *lo, char ew)
{
    int32_t lat, lon;
    if (!parse_nmea_deg(la, 2u, 'N', 'S', ns, H->gps_lat_str, &lat) ||
        !parse_nmea_deg(lo, 3u, 'E', 'W', ew, H->gps_lon_str, &lon))
        return 0;
    H->my_lat = lat;
    H->my_lon = lon;
    return 1;
}

static int parse_nmea_line(char *p)
{
    const char *f[10];
    unsigned n = 0u, len = 0u;
    while (p[len]) ++len;
    if (len < 6u || p[0] != '$') return 0;
    for (unsigned i = 0u; i < len && n < 10u; ++i) {
        if (p[i] == '*') { p[i] = 0; break; }
        if (p[i] == ',') { p[i] = 0; f[n++] = p + i + 1u; }
    }
    if (p[3] == 'R' && p[4] == 'M' && p[5] == 'C' && n >= 7u) {
        H->gps_seen = 1u;
        if (f[1][0] == 'A' && apply_gps_pos(f[2], f[3][0], f[4], f[5][0])) {
            H->my_fix = 1u;
            unsigned kn10 = tenths_str(f[6]);
            H->my_knots10 = (uint16_t)(kn10 > 9999u ? 9999u : kn10);
            H->my_kmh10 = (uint16_t)((H->my_knots10 * 1852u) / 1000u);
            if (n > 7u && is_dig((uint8_t)f[7][0]))
                H->my_course = (uint16_t)((tenths_str(f[7]) / 10u) % 360u);
            H->gps_tick = HUB_TICK;
        } else if (f[1][0] == 'V') {
            H->my_fix = 0u;
        }
        return 1;
    }
    if (p[3] == 'G' && p[4] == 'G' && p[5] == 'A' && n >= 6u) {
        H->gps_seen = 1u;
        if (f[5][0] > '0' && apply_gps_pos(f[1], f[2][0], f[3], f[4][0])) {
            H->my_fix = 1u;
            H->gps_tick = HUB_TICK;
        } else if (f[5][0] == '0') {
            H->my_fix = 0u;
        }
        return 1;
    }
    return 0;
}
#endif

#ifdef HUB_WITH_RING
static unsigned d_val(uint8_t c) { return is_dig(c) ? (unsigned)(c - '0') : 0u; }

static int same_str(const char *a, const char *b)
{
    while (*a && *a == *b) { ++a; ++b; }
    return *a == *b;
}

static void copy_str(char *dst, const char *src, unsigned max)
{
    unsigned i = 0u;
    for (; i + 1u < max && src[i]; ++i) dst[i] = src[i];
    dst[i] = 0;
}

static int parse_coord_pos(const uint8_t *p, unsigned deg_digits, int32_t *out)
{
    unsigned deg = 0u;
    for (unsigned i = 0u; i < deg_digits; ++i) deg = deg * 10u + d_val(p[i]);
    p += deg_digits;
    if (p[2] != '.') return 0;
    unsigned v = deg * 6000u + (d_val(p[0]) * 10u + d_val(p[1])) * 100u + d_val(p[3]) * 10u + d_val(p[4]);
    uint8_t h = p[5] | 0x20u;
    if (h == 's' || h == 'w') *out = -(int32_t)v;
    else if (h == 'n' || h == 'e') *out = (int32_t)v;
    else return 0;
    return 1;
}

static unsigned parse_pos_info(struct pkt_item *it, const uint8_t *p, unsigned left)
{
    if (left >= 19u && (is_dig(p[0]) || p[0] == ' ')) {
        if (!parse_coord_pos(p, 2u, &it->lat) || !parse_coord_pos(p + 9u, 3u, &it->lon)) return 0u;
        it->has_pos = 1u;
        return 19u;
    }
    if (left >= 13u) {
        unsigned y = 0u, x = 0u;
        for (unsigned i = 1u; i <= 4u; ++i) {
            if (p[i] < 33u || p[i] > 124u || p[i + 4u] < 33u || p[i + 4u] > 124u) return 0u;
            y = y * 91u + (p[i] - 33u);
            x = x * 91u + (p[i + 4u] - 33u);
        }
        it->lat = 540000 - (int32_t)(y / 380926u * 6000u + (y % 380926u) * 6000u / 380926u);
        it->lon = (int32_t)(x / 190463u * 6000u + (x % 190463u) * 6000u / 190463u) - 1080000;
        it->has_pos = 1u;
        return 13u;
    }
    return 0u;
}

static int parse_mice_pos(struct pkt_item *it, const char *dest, const uint8_t *info, unsigned len)
{
    unsigned d[6];
    if (len < 9u) return 0;
    for (unsigned i = 0u; i < 6u; ++i) {
        char c = dest[i];
        if (c >= '0' && c <= '9') d[i] = (unsigned)(c - '0');
        else if (c >= 'A' && c <= 'J') d[i] = (unsigned)(c - 'A');
        else if (c >= 'P' && c <= 'Y') d[i] = (unsigned)(c - 'P');
        else if (c == 'K' || c == 'L' || c == 'Z') d[i] = 0u;
        else return 0;
    }
    int32_t lat = (int32_t)((d[0] * 10u + d[1]) * 6000u + (d[2] * 10u + d[3]) * 100u + d[4] * 10u + d[5]);
    int deg = (int)info[1] - 28 + (dest[4] >= 'P' ? 100 : 0);
    if (deg >= 180 && deg <= 189) deg -= 80;
    else if (deg >= 190 && deg <= 199) deg -= 190;
    int min = (int)info[2] - 28;
    if (min >= 60) min -= 60;
    int hun = (int)info[3] - 28;
    if (deg < 0 || deg > 179 || min < 0 || hun < 0 || hun > 99) return 0;
    int32_t lon = deg * 6000 + min * 100 + hun;
    it->lat = (dest[3] >= 'P') ? lat : -lat;
    it->lon = (dest[5] >= 'P') ? -lon : lon;
    it->has_pos = 1u;
    return 1;
}

static void find_station_pos(const char *call, int32_t *lat, int32_t *lon, uint8_t *has_pos)
{
    for (unsigned i = 0u; i < H->pkt_count; ++i) {
        if (H->pkt[i].has_pos && same_str(H->pkt[i].call, call)) {
            *lat = H->pkt[i].lat;
            *lon = H->pkt[i].lon;
            *has_pos = 1u;
            return;
        }
    }
}

static void push_pkt(const struct pkt_item *item)
{
    unsigned lim = (H->pkt_count < HUB_PKTS) ? H->pkt_count : (HUB_PKTS - 1u);
    for (unsigned i = lim; i > 0u; --i)
        H->pkt[i] = H->pkt[i - 1u];
    H->pkt[0] = *item;
    if (H->pkt_count < HUB_PKTS) H->pkt_count++;
    if (H->sel + 1u < H->pkt_count && H->sel > 0u) H->sel++;
}

static int got_reply_ack(const char *from, const uint8_t *p, unsigned len, int rej)
{
    unsigned id = 0u;
    for (unsigned i = 0u; i < len && is_dig(p[i]); ++i) {
        id = id * 10u + (unsigned)(p[i] - '0');
        if (id > 99u) return 0;
    }
    if (!id) return 0;
    for (unsigned i = 0u; i < H->pkt_count; ++i) {
        struct pkt_item *m = &H->pkt[i];
        if (m->kind == PKT_SENT && m->msg_id == id && same_str(m->call, from)) {
            if (rej) m->rejected = 1u;
            else m->acked = 1u;
            return 1;
        }
    }
    return 0;
}

static void decode_call(const uint8_t *a, char *out)
{
    unsigned n = 0u;
    for (unsigned i = 0u; i < 6u; ++i) {
        uint8_t c = (uint8_t)(a[i] >> 1);
        if (!c || c == ' ') break;
        out[n++] = (char)c;
    }
    unsigned ssid = (a[6] >> 1) & 15u;
    if (ssid) {
        out[n++] = '-';
        if (ssid >= 10u) { out[n++] = '1'; ssid -= 10u; }
        out[n++] = (char)('0' + ssid);
    }
    out[n] = 0;
}

static int parse_ax25(const uint8_t *f, unsigned len)
{
    if (len < 17u) return 0;
    unsigned at = 14u;
    while (!(f[at - 1u] & 1u) && at + 7u <= len && at < 70u) at += 7u;
    if (!(f[at - 1u] & 1u) || at + 2u >= len) return 0;
    if (f[at] != 0x03u || f[at + 1u] != 0xF0u) return 0;

    char dest[8], from[HUB_CALL];
    for (unsigned i = 0u; i < 6u; ++i) {
        uint8_t c = (uint8_t)(f[i] >> 1);
        dest[i] = c ? (char)c : ' ';
    }
    dest[6] = 0;
    decode_call(f + 7u, from);

    const uint8_t *info = f + at + 2u;
    unsigned ilen = len - (at + 2u);
    if (!ilen) return 0;

    H->rx_count++;
    H->rx_flash = HUB_TICK;

    struct pkt_item it;
    memset(&it, 0, sizeof it);
    copy_str(it.call, from, HUB_CALL);
    it.heard_tick = HUB_TICK;
    find_station_pos(from, &it.lat, &it.lon, &it.has_pos);

    char type = (char)info[0];
    if (type == ':' && ilen >= 12u && info[10] == ':') {
        unsigned alen = 9u;
        while (alen > 0u && info[1u + alen - 1u] == ' ') --alen;
        char addr[HUB_CALL];
        for (unsigned i = 0u; i < alen && i < HUB_CALL - 1u; ++i) addr[i] = (char)info[1u + i];
        addr[alen < HUB_CALL ? alen : HUB_CALL - 1u] = 0;
        const uint8_t *body = info + 11u;
        unsigned blen = ilen - 11u;
        if (same_str(addr, H->cfg.call)) {
            if (blen >= 4u && body[0] == 'a' && body[1] == 'c' && body[2] == 'k' && is_dig(body[3])) {
                if (got_reply_ack(from, body + 3u, blen - 3u, 0)) return 1;
            } else if (blen >= 4u && body[0] == 'r' && body[1] == 'e' && body[2] == 'j' && is_dig(body[3])) {
                if (got_reply_ack(from, body + 3u, blen - 3u, 1)) return 1;
            }
        }
        unsigned tlen = 0u;
        while (tlen < blen && body[tlen] != '{') ++tlen;
        it.kind = PKT_MSG;
        unsigned copy_n = tlen < HUB_TEXT - 1u ? tlen : HUB_TEXT - 1u;
        for (unsigned i = 0u; i < copy_n; ++i) {
            uint8_t c = body[i];
            it.text[i] = (c >= ' ' && c <= '~') ? (char)c : ' ';
        }
        it.text[copy_n] = 0;
        push_pkt(&it);
        return 1;
    }

    unsigned text_off = 0u;
    if (type == '!' || type == '=') {
        it.kind = PKT_POS;
        unsigned used = parse_pos_info(&it, info + 1u, ilen - 1u);
        text_off = used ? (1u + used) : 1u;
    } else if ((type == '/' || type == '@') && ilen > 8u) {
        it.kind = PKT_POS;
        unsigned used = parse_pos_info(&it, info + 8u, ilen - 8u);
        text_off = used ? (8u + used) : 1u;
    } else if ((type == '`' || type == '\'') && parse_mice_pos(&it, dest, info, ilen)) {
        it.kind = PKT_POS;
        text_off = 9u;
    } else {
        it.kind = PKT_STS;
        text_off = (type == '>') ? 1u : 0u;
    }

    unsigned n = 0u;
    for (unsigned i = text_off; i < ilen && n < HUB_TEXT - 1u; ++i) {
        uint8_t c = info[i];
        it.text[n++] = (c >= ' ' && c <= '~') ? (char)c : ' ';
    }
    it.text[n] = 0;
    push_pkt(&it);
    return 1;
}
#endif

#if defined(HUB_WITH_RING) || defined(HUB_WITH_GPS)
static int flush_nmea(void)
{
    if (!H->nmea_len) return 0;
    H->nmea[H->nmea_len] = 0;
    H->nmea_len = 0u;
    return parse_nmea_line(H->nmea);
}

int hub_poll_ring(void)
{
    int changed = 0;
    unsigned w = HUB_RING_WRITE & HUB_RING_MASK;
    unsigned r = HUB_RING_READ & HUB_RING_MASK;
    while (r != w) {
        uint8_t b = HUB_RING[r];
        r = (r + 1u) & HUB_RING_MASK;
        if (b == 0xC0u) {
            if (H->frame_len > 1u && H->frame_cmd == 0x00u) {
#ifdef HUB_WITH_RING
                if (parse_ax25(H->frame, H->frame_len - 1u)) changed = 1;
#endif
            } else if (H->frame_cmd == 0x10u) {
                if (flush_nmea()) changed = 1;
            }
            H->frame_len = 0u;
            H->frame_cmd = 0u;
            H->escape = 0u;
            continue;
        }
        if (H->escape) {
            b = (b == 0xDCu) ? 0xC0u : (b == 0xDDu) ? 0xDBu : b;
            H->escape = 0u;
        } else if (b == 0xDBu) {
            H->escape = 1u;
            continue;
        }
        if (!H->frame_len) {
            H->frame_cmd = b;
            H->frame_len = 1u;
        } else if (H->frame_cmd == 0x10u) {
            if (b == '$') H->nmea_len = 0u;
            if (b == '\r' || b == '\n') {
                if (flush_nmea()) changed = 1;
            } else if (H->nmea_len < HUB_NMEA_MAX - 1u) {
                H->nmea[H->nmea_len++] = (char)b;
            }
#ifdef HUB_WITH_RING
        } else if (H->frame_cmd == 0x00u && H->frame_len <= HUB_FRAME_MAX) {
            H->frame[H->frame_len - 1u] = b;
            H->frame_len++;
#endif
        }
    }
    HUB_RING_READ = (uint16_t)r;

    if (H->rx_flash && (uint32_t)(HUB_TICK - H->rx_flash) >= 100u) {
        H->rx_flash = 0u;
        changed = 1;
    }
    if (H->my_fix && (uint32_t)(HUB_TICK - H->gps_tick) >= 1000u) {
        H->my_fix = 0u;
        changed = 1;
    }
    return changed;
}
#endif

#ifdef HUB_WITH_EDIT
static const char *const EDIT_KEYS[10] = {
    " 0", ".,?!-/@1", "ABC2", "DEF3", "GHI4", "JKL5", "MNO6", "PQRS7", "TUV8", "WXYZ9"
};

void hub_edit_init(struct hub_edit *e, char *buf, unsigned max, int caps_call)
{
    e->buf = buf;
    e->max = (uint8_t)max;
    e->caps_call = (uint8_t)caps_call;
    e->digit = 255u;
    e->tick = 0u;
    unsigned n = 0u;
    while (buf[n] && n < max) ++n;
    buf[n] = 0;
    e->len = (uint8_t)n;
}

void hub_edit_digit(struct hub_edit *e, unsigned digit, uint32_t now)
{
    if (digit > 9u) return;
    const char *set = EDIT_KEYS[digit];
    unsigned sz = 0u, start = 0u, n = e->len;
    while (set[sz]) ++sz;
    if (n && digit == e->digit && (uint32_t)(now - e->tick) < 90u) {
        while (start < sz && set[start] != e->buf[n - 1u]) ++start;
        ++start;
        --n;
    } else if (n >= e->max) {
        return;
    }
    for (unsigned k = 0u; k < sz; ++k) {
        char c = set[(start + k) % sz];
        if (e->caps_call && !(c == '-' || (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z')))
            continue;
        e->buf[n] = c;
        e->buf[n + 1u] = 0;
        e->len = (uint8_t)(n + 1u);
        e->digit = (uint8_t)digit;
        e->tick = now;
        return;
    }
}

void hub_edit_back(struct hub_edit *e)
{
    if (e->len) e->buf[--e->len] = 0;
    e->digit = 255u;
}
#endif
