/* .APRS CFG: 3 FRQ tab (144.800 TR/EU etc.), 4 CFG tab (Callsign, Fixed Comment,
 * Symbol, Path, 5 Preset Locations), and power-cut-safe NOR persistence at 0x3FA000/B000. */
#include "aprs_hub.h"

void *memset(void *dst, int value, unsigned n);

enum { SECTOR_A = 0x3FA000u, SECTOR_B = 0x3FB000u, GAME_DIR = 0xA1F000u,
       SECTOR_BYTES = 4096u, REC_BODY = 248u, COMMIT_AT = 252u, REC_BYTES = 256u };

static const uint8_t CFG_MAGIC[8] = { 'H','9','A','P','C','F','G','1' };
static const uint8_t CFG_DONE[4]  = { 'D','O','N','E' };

static const uint32_t PRESET_FRQ[4] = { 14480000u, 14439000u, 14582500u, 43250000u };
static const char *const FRQ_LABELS[5] = {
    "144.800 MHz TR/EU",
    "144.390 MHz NA",
    "145.825 MHz ISS",
    "432.500 MHz UHF",
    "CUSTOM FREQUENCY..."
};

static uint32_t crc32_calc(const uint8_t *p, unsigned len)
{
    uint32_t crc = ~0u;
    for (unsigned i = 0u; i < len; ++i) {
        if (i >= 12u && i < 16u) continue;
        crc ^= p[i];
        for (unsigned b = 0u; b < 8u; ++b)
            crc = (crc >> 1) ^ ((0u - (crc & 1u)) & 0xEDB88320u);
    }
    return ~crc;
}

static uint32_t get32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static void put32(uint8_t *p, uint32_t v)
{
    for (unsigned i = 0u; i < 4u; ++i) p[i] = (uint8_t)(v >> (8u * i));
}

static int eq_bytes(const uint8_t *a, const uint8_t *b, unsigned n)
{
    for (unsigned i = 0u; i < n; ++i) if (a[i] != b[i]) return 0;
    return 1;
}

static int is_blank(const uint8_t *p, unsigned n)
{
    for (unsigned i = 0u; i < n; ++i) if (p[i] != 0xFFu) return 0;
    return 1;
}

static int nor_ownership_ok(const struct h9_api *api)
{
    if (!HUB_NOR_READY) return 0;
    uint8_t dir[32];
    api->read(dir, GAME_DIR, sizeof dir);
    if (!eq_bytes(dir, (const uint8_t *)"H9DATA01", 8u)) return 1;
    uint32_t extent = get32(dir + 8u);
    return (SECTOR_A + 0x2000u <= 0xA20000u) || (extent <= SECTOR_A - 0xA20000u);
}

static int inspect_sector(const struct h9_api *api, uint32_t base, uint8_t buf[REC_BYTES], uint32_t *gen, int *empty)
{
    uint32_t tail[8];
    for (unsigned at = 0u; at < REC_BYTES; at += 32u)
        api->read(buf + at, base + at, 32u);
    int tail_blank = 1;
    for (unsigned at = REC_BYTES; at < SECTOR_BYTES; at += 32u) {
        api->read(tail, base + at, 32u);
        if (!is_blank((const uint8_t *)tail, 32u)) { tail_blank = 0; break; }
    }
    *gen = 0u;
    *empty = 0;
    if (is_blank(buf, REC_BYTES) && tail_blank) { *empty = 1; return 0; }
    if (!tail_blank) return -1;
    if (eq_bytes(buf, (const uint8_t *)"H9MAIL01", 8u)) { *empty = 1; return 0; } /* safe upgrade */
    if (!eq_bytes(buf, CFG_MAGIC, 8u)) return -1;
    uint32_t g = get32(buf + 8u);
    if (g && eq_bytes(buf + COMMIT_AT, CFG_DONE, 4u) && get32(buf + 12u) == crc32_calc(buf, REC_BODY)) {
        *gen = g;
        return 1;
    }
    return 0; /* partial */
}

static void cfg_load_nor(const struct h9_api *api)
{
    if (!nor_ownership_ok(api)) return;
    uint8_t buf[2][REC_BYTES];
    uint32_t gen[2];
    int empty[2], st[2];
    st[0] = inspect_sector(api, SECTOR_A, buf[0], &gen[0], &empty[0]);
    st[1] = inspect_sector(api, SECTOR_B, buf[1], &gen[1], &empty[1]);
    int pick = -1;
    if (st[0] == 1 && st[1] == 1) pick = (gen[1] > gen[0]) ? 1 : 0;
    else if (st[0] == 1) pick = 0;
    else if (st[1] == 1) pick = 1;
    if (pick >= 0) {
        const uint8_t *s = buf[pick] + 16u;
        for (unsigned i = 0u; i < sizeof(struct aprs_cfg); ++i)
            ((uint8_t *)&H->cfg)[i] = s[i];
        H->cfg.call[HUB_CALL - 1u] = 0;
        H->cfg.comment[HUB_COMMENT - 1u] = 0;
        if (H->cfg.freq < HUB_MIN_RX || H->cfg.freq > HUB_MAX_RX) H->cfg.freq = HUB_DEF_FREQ;
    }
}

static int cfg_save_nor(const struct h9_api *api)
{
    if (!nor_ownership_ok(api)) return 0;
    uint8_t buf[REC_BYTES];
    uint32_t gen0 = 0u, gen1 = 0u;
    int e0 = 0, e1 = 0;
    int s0 = inspect_sector(api, SECTOR_A, buf, &gen0, &e0);
    int s1 = inspect_sector(api, SECTOR_B, buf, &gen1, &e1);
    if (s0 < 0 || s1 < 0) return 0;

    unsigned target = 0u;
    uint32_t next_gen = 1u;
    if (s0 == 1 && s1 == 1) {
        target = (gen1 > gen0) ? 0u : 1u;
        next_gen = (gen1 > gen0 ? gen1 : gen0) + 1u;
    } else if (s0 == 1) {
        target = 1u;
        next_gen = gen0 + 1u;
    } else if (s1 == 1) {
        target = 0u;
        next_gen = gen1 + 1u;
    }

    uint32_t addr = target ? SECTOR_B : SECTOR_A;
    memset(buf, 0xFFu, sizeof buf);
    for (unsigned i = 0u; i < 8u; ++i) buf[i] = CFG_MAGIC[i];
    put32(buf + 8u, next_gen);
    for (unsigned i = 0u; i < sizeof(struct aprs_cfg); ++i)
        buf[16u + i] = ((const uint8_t *)&H->cfg)[i];
    put32(buf + 12u, crc32_calc(buf, REC_BODY));
    for (unsigned i = 0u; i < 4u; ++i) buf[COMMIT_AT + i] = CFG_DONE[i];

    hub_nor_erase(addr >> 12);
    for (unsigned at = 0u; at < REC_BODY; at += 32u)
        hub_nor_prog(buf + at, addr + at, 32u);
    hub_nor_prog(buf + COMMIT_AT, addr + COMMIT_AT, 4u);

    uint8_t chk[REC_BYTES];
    uint32_t cg = 0u;
    int ce = 0;
    return inspect_sector(api, addr, chk, &cg, &ce) == 1;
}

static uint32_t enter_custom_freq(void)
{
    char digits[8];
    unsigned len = 0u;
    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title("CUSTOM APRS FREQ");
    gfx_text(UI_LEFT, 22u, "EX: 144800 = 144.800 MHz", 26u, 1u, UI_DIM, UI_BG);
    gfx_text(UI_LEFT, 96u, "TX: 144-148 OR 430-440", 26u, 1u, UI_DIM, UI_BG);
    ui_footer("0-9 NUM  MNU OK  BK DEL");
    gfx_wait_release();

    for (;;) {
        char line[12];
        unsigned pos = 0u;
        for (unsigned i = 0u; i < 8u; ++i) {
            if (i == 3u) line[pos++] = '.';
            line[pos++] = (i < len) ? digits[i] : '_';
        }
        line[pos] = 0;
        gfx_fill(0u, 44u, H9_WIDTH, 32u, UI_BG);
        gfx_text(8u, 48u, line, 9u, 2u, UI_EDIT, UI_BG);
        gfx_text(122u, 56u, "MHz", 3u, 1u, UI_ACCENT, UI_BG);

        for (;;) {
            h9_delay(2u);
            unsigned key = h9_key_ramp(&H->keys, h9_key(), HUB_TICK, 0u);
            if (!key) continue;
            if (key >= KEY_0 && key <= KEY_9) {
                if (len < 8u) digits[len++] = (char)('0' + (key - KEY_0));
                break;
            }
            if (key == H9_KEY_BACK) {
                if (len) { len--; break; }
                gfx_wait_release();
                return 0u;
            }
            if (key == H9_KEY_MENU) {
                if (!len) { gfx_wait_release(); return 0u; }
                uint32_t v = 0u;
                for (unsigned i = 0u; i < len; ++i) v = v * 10u + (unsigned)(digits[i] - '0');
                for (unsigned i = len; i < 8u; ++i) v *= 10u;
                if (len >= 3u && v >= HUB_MIN_RX && v <= HUB_MAX_RX) {
                    gfx_wait_release();
                    return v;
                }
                len = 0u;
                gfx_text(UI_LEFT, 80u, "RANGE 18-600 MHz", 26u, 1u, UI_DANGER, UI_BG);
                break;
            }
        }
    }
}

static int parse_latlon_digits(const char *d, unsigned deg_digits, int neg, int32_t *out)
{
    unsigned deg = 0u, min = 0u, hun = 0u;
    for (unsigned i = 0u; i < deg_digits; ++i) deg = deg * 10u + (unsigned)(d[i] - '0');
    min = (unsigned)(d[deg_digits] - '0') * 10u + (unsigned)(d[deg_digits + 1u] - '0');
    hun = (unsigned)(d[deg_digits + 2u] - '0') * 10u + (unsigned)(d[deg_digits + 3u] - '0');
    if (min >= 60u) return 0;
    if (deg_digits == 2u && deg > 89u) return 0;
    if (deg_digits == 3u && deg > 179u) return 0;
    int32_t v = (int32_t)(deg * 6000u + min * 100u + hun);
    *out = neg ? -v : v;
    return 1;
}

static void edit_preset_slot(unsigned slot)
{
    struct preset_pos *pr = &H->cfg.presets[slot];
    unsigned row = 0u; /* 0 NAME, 1 LAT, 2 LON, 3 SAVE GPS, 4 DONE */
    int typing = 0;
    struct hub_edit ed;
    char d_lat[8] = "410000", d_lon[8] = "0290000";
    unsigned lat_s = 0u, lon_e = 0u;
    if (pr->valid) {
        int32_t a = pr->lat < 0 ? -pr->lat : pr->lat;
        lat_s = (pr->lat < 0);
        hub_num(d_lat, (unsigned)(a / 6000), 2u);
        hub_num(d_lat + 2, (unsigned)((a % 6000) / 100), 2u);
        hub_num(d_lat + 4, (unsigned)(a % 100), 2u);
        a = pr->lon < 0 ? -pr->lon : pr->lon;
        lon_e = (pr->lon < 0);
        hub_num(d_lon, (unsigned)(a / 6000), 3u);
        hub_num(d_lon + 3, (unsigned)((a % 6000) / 100), 2u);
        hub_num(d_lon + 5, (unsigned)(a % 100), 2u);
    }
    char cbuf[8];
    unsigned clen = 0u, max_c = 6u;

    for (;;) {
        char b[28], *p;
        gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
        p = hub_str(b, "PRESET SLOT ");
        hub_num(p, slot + 1u, 1u);
        ui_title(b);

        for (unsigned r = 0u; r < 5u; ++r) {
            unsigned y = 24u + r * 16u;
            int sel = (r == row);
            uint16_t bg = (typing && sel) ? UI_EDIT : sel ? UI_ACCENT : UI_BG;
            uint16_t fg = (typing && sel) || sel ? UI_BG : UI_TEXT;
            if (r == 0u) {
                p = hub_str(b, "NAME ");
                p = hub_str(p, pr->name);
                if (typing && sel) *p++ = '_';
                *p = 0;
            } else if (r == 1u) {
                p = hub_str(b, "LAT  ");
                const char *src = (typing && sel) ? cbuf : d_lat;
                unsigned n = (typing && sel) ? clen : 6u;
                for (unsigned i = 0u; i < 6u; ++i) {
                    if (i == 4u) *p++ = '.';
                    *p++ = (i < n) ? src[i] : '_';
                }
                *p++ = ' ';
                *p++ = lat_s ? 'S' : 'N';
                *p = 0;
            } else if (r == 2u) {
                p = hub_str(b, "LON  ");
                const char *src = (typing && sel) ? cbuf : d_lon;
                unsigned n = (typing && sel) ? clen : 7u;
                for (unsigned i = 0u; i < 7u; ++i) {
                    if (i == 5u) *p++ = '.';
                    *p++ = (i < n) ? src[i] : '_';
                }
                *p++ = ' ';
                *p++ = lon_e ? 'W' : 'E';
                *p = 0;
            } else if (r == 3u) {
                hub_str(b, H->my_fix ? "USE CURRENT GPS FIX" : "NO GPS FIX (WAIT)");
            } else {
                hub_str(b, "APPLY & BACK");
            }
            hub_line(y, b, fg, bg);
        }
        ui_footer(typing ? "0-9 TYPE  BK DEL  MNU OK" : "MNU EDIT 5:N/S/W/E BK:OK");

        h9_delay(2u);
        unsigned key = h9_key_ramp(&H->keys, h9_key(), HUB_TICK, typing ? 0u : 1u);
        while (!key) {
            h9_delay(2u);
            key = h9_key_ramp(&H->keys, h9_key(), HUB_TICK, typing ? 0u : 1u);
        }

        if (typing) {
            if (row == 0u) {
                if (key >= KEY_0 && key <= KEY_9) hub_edit_digit(&ed, key - KEY_0, HUB_TICK);
                else if (key == H9_KEY_BACK) hub_edit_back(&ed);
                else if (key == H9_KEY_MENU) typing = 0;
            } else {
                if (key >= KEY_0 && key <= KEY_9 && clen < max_c)
                    cbuf[clen++] = (char)('0' + (key - KEY_0));
                else if (key == H9_KEY_BACK && clen)
                    clen--;
                else if (key == H9_KEY_MENU) {
                    if (row == 1u && clen == 6u) {
                        for (unsigned i = 0u; i < 6u; ++i) d_lat[i] = cbuf[i];
                    } else if (row == 2u && clen == 7u) {
                        for (unsigned i = 0u; i < 7u; ++i) d_lon[i] = cbuf[i];
                    }
                    typing = 0;
                }
            }
            continue;
        }

        if (key == H9_KEY_BACK || (key == H9_KEY_MENU && row == 4u)) {
            int32_t la, lo;
            if (parse_latlon_digits(d_lat, 2u, (int)lat_s, &la) &&
                parse_latlon_digits(d_lon, 3u, (int)lon_e, &lo)) {
                pr->lat = la;
                pr->lon = lo;
                pr->valid = 1u;
            }
            gfx_wait_release();
            return;
        }
        if (key == H9_KEY_UP) row = row ? row - 1u : 4u;
        else if (key == H9_KEY_DOWN) row = (row + 1u) % 5u;
        else if (key == KEY_5 && row == 1u) lat_s ^= 1u;
        else if (key == KEY_5 && row == 2u) lon_e ^= 1u;
        else if (key == H9_KEY_MENU) {
            if (row == 0u) { hub_edit_init(&ed, pr->name, 7u, 1); typing = 1; }
            else if (row == 1u) { clen = 0u; max_c = 6u; typing = 1; }
            else if (row == 2u) { clen = 0u; max_c = 7u; typing = 1; }
            else if (row == 3u && H->my_fix) {
                pr->lat = H->my_lat;
                pr->lon = H->my_lon;
                pr->valid = 1u;
                gfx_wait_release();
                return;
            }
        }
    }
}

static void draw_frq(unsigned sel, const char *status, uint16_t scol)
{
    char b[28], *p;
    hub_title("APRS FREQ");
    gfx_fill(0u, 17u, H9_WIDTH, 86u, UI_BG);

    p = hub_str(b, "ACTIVE: ");
    hub_freq_str(p, H->cfg.freq);
    hub_line(20u, b, UI_OK, UI_BG);

    for (unsigned i = 0u; i < 5u; ++i) {
        unsigned y = 34u + i * 13u;
        int is_s = (i == sel);
        uint16_t bg = is_s ? UI_ACCENT : UI_BG;
        uint16_t fg = is_s ? UI_BG : (i < 4u && PRESET_FRQ[i] == H->cfg.freq ? UI_OK : UI_TEXT);
        hub_line(y, FRQ_LABELS[i], fg, bg);
    }
    hub_pad(b, hub_str(b, status), 26u);
    hub_line(104u, b, scol, UI_BG);
    hub_draw_tabs(TAB_FRQ);
}

static void draw_cfg(unsigned sel, int typing, const char *status, uint16_t scol)
{
    char b[30], *p;
    hub_title("APRS SETUP");
    gfx_fill(0u, 17u, H9_WIDTH, 86u, UI_BG);

    for (unsigned i = 0u; i < 6u; ++i) {
        unsigned y = 20u + i * 13u;
        int is_s = (i == sel);
        int ed = (typing && is_s);
        uint16_t bg = ed ? UI_EDIT : is_s ? UI_ACCENT : UI_BG;
        uint16_t fg = (ed || is_s) ? UI_BG : UI_TEXT;
        if (i == 0u) {
            p = hub_str(b, "CALL ");
            p = hub_str(p, H->cfg.call[0] || ed ? H->cfg.call : "-");
            if (ed) { *p++ = '_'; *p = 0; }
        } else if (i == 1u) {
            p = hub_str(b, "MSG  ");
            unsigned l = 0u;
            while (H->cfg.comment[l]) ++l;
            const char *v = (l > 18u) ? (H->cfg.comment + l - 18u) : H->cfg.comment;
            p = hub_str(p, v[0] || ed ? v : "-");
            if (ed) { *p++ = '_'; *p = 0; }
        } else if (i == 2u) {
            p = hub_str(b, "SYM  ");
            hub_str(p, hub_symbol_name(H->cfg.symbol_idx));
        } else if (i == 3u) {
            p = hub_str(b, "PATH ");
            hub_str(p, hub_path_str(H->cfg.path_idx));
        } else if (i == 4u) {
            p = hub_str(b, "POS  SLOT ");
            p = hub_num(p, H->preset_sel + 1u, 1u);
            *p++ = ' ';
            hub_str(p, H->cfg.presets[H->preset_sel].name);
        } else {
            hub_str(b, "SAVE TO FLASH");
            if (!is_s) fg = UI_OK;
        }
        hub_line(y, b, fg, bg);
    }
    hub_pad(b, hub_str(b, status), 26u);
    hub_line(104u, b, scol, UI_BG);
    if (typing)
        hub_line(UI_FOOT_Y, "0-9 TYPE  BK DEL  MNU OK  ", UI_HINT, UI_BG);
    else
        hub_draw_tabs(TAB_CFG);
}

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)self;
    hub_open();

    if (H->cfg_action == CFG_OP_LOAD) {
        H->cfg_action = CFG_OP_UI;
        cfg_load_nor(api);
        H->cfg_loaded = 1u;
        hub_go(api, H->cfg_return == PAGE_TX ? MOD_TX : MOD_RX);
        return 0;
    }
    if (H->cfg_action == CFG_OP_SAVE) {
        H->cfg_action = CFG_OP_UI;
        H->cfg_status = (uint8_t)cfg_save_nor(api);
        hub_go(api, H->cfg_return == PAGE_TX ? MOD_TX : H->cfg_return == PAGE_RX ? MOD_RX : MOD_CFG);
        return 0;
    }

    unsigned sel = 0u;
    int typing = 0;
    struct hub_edit ed;
    char status[28];
    uint16_t scol = UI_DIM;
    hub_str(status, H->cfg_tab == 0u ? "MNU:SELECT APRS FREQ" : "5:NEXT POS  MNU:EDIT/SV");

    if (H->cfg_tab == 0u) draw_frq(sel, status, scol);
    else draw_cfg(sel, typing, status, scol);
    gfx_wait_release();

    for (;;) {
        h9_delay(2u);
        unsigned key = h9_key_ramp(&H->keys, h9_key(), HUB_TICK, typing ? 0u : 1u);
        if (!key) continue;

        if (typing) {
            if (key >= KEY_0 && key <= KEY_9) hub_edit_digit(&ed, key - KEY_0, HUB_TICK);
            else if (key == H9_KEY_BACK) hub_edit_back(&ed);
            else if (key == H9_KEY_MENU) typing = 0;
            draw_cfg(sel, typing, status, scol);
            continue;
        }

        if (key == H9_KEY_BACK) {
            hub_go(api, MOD_RX);
            return 0;
        }

        unsigned cur_tab = (H->cfg_tab == 0u) ? TAB_FRQ : TAB_CFG;
        if (key == KEY_3 && H->cfg_tab != 0u) {
            H->cfg_tab = 0u; sel = 0u;
            hub_str(status, "MNU:SELECT APRS FREQ"); scol = UI_DIM;
            draw_frq(sel, status, scol);
            continue;
        }
        if (key == KEY_4 && H->cfg_tab != 1u) {
            H->cfg_tab = 1u; sel = 0u;
            hub_str(status, "5:NEXT POS  MNU:EDIT/SV"); scol = UI_DIM;
            draw_cfg(sel, typing, status, scol);
            continue;
        }
        if (hub_handle_tab(api, key, cur_tab)) return 0;

        if (H->cfg_tab == 0u) {
            if (key == H9_KEY_UP) sel = sel ? sel - 1u : 4u;
            else if (key == H9_KEY_DOWN) sel = (sel + 1u) % 5u;
            else if (key == H9_KEY_MENU) {
                uint32_t nf = (sel < 4u) ? PRESET_FRQ[sel] : enter_custom_freq();
                if (nf) {
                    H->cfg.freq = nf;
                    hub_tune_rx(nf, H->mon_on);
                    int ok = cfg_save_nor(api);
                    hub_str(status, ok ? "FREQ SAVED TO FLASH" : "FREQ ACTIVE (RAM)");
                    scol = UI_OK;
                }
            }
            draw_frq(sel, status, scol);
        } else {
            if (key == H9_KEY_UP) sel = sel ? sel - 1u : 5u;
            else if (key == H9_KEY_DOWN) sel = (sel + 1u) % 6u;
            else if (key == KEY_5 && sel == 4u) {
                H->preset_sel = (uint8_t)((H->preset_sel + 1u) % HUB_PRESETS);
            } else if (key == H9_KEY_MENU) {
                if (sel == 0u) { hub_edit_init(&ed, H->cfg.call, HUB_CALL - 1u, 1); typing = 1; }
                else if (sel == 1u) { hub_edit_init(&ed, H->cfg.comment, HUB_COMMENT - 1u, 0); typing = 1; }
                else if (sel == 2u) { H->cfg.symbol_idx = (uint8_t)((H->cfg.symbol_idx + 1u) % 5u); }
                else if (sel == 3u) { H->cfg.path_idx = (uint8_t)((H->cfg.path_idx + 1u) % 4u); }
                else if (sel == 4u) { edit_preset_slot(H->preset_sel); }
                else {
                    int ok = cfg_save_nor(api);
                    hub_str(status, ok ? "SAVED TO FLASH" : "FLASH BUSY / RAM ONLY");
                    scol = ok ? UI_OK : UI_DANGER;
                }
            }
            draw_cfg(sel, typing, status, scol);
        }
    }
}
