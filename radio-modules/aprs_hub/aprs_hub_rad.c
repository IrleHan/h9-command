/* .APRS RAD: Packet detail, bird's-eye distance/bearing, and Mini Radar/Compass
 * with NORTH-UP and COURSE-UP (speed >= 3.0 km/h) modes. */
#include "aprs_hub.h"

enum { CX = 127, CY = 48, RAD_R = 23, ZOOMS = 8 };
static const uint16_t ZOOM_KM[ZOOMS] = { 1, 2, 5, 10, 20, 50, 100, 250 };

/* sin(deg) in Q10 ([-1024..1024]), 10-deg LUT. */
static const int16_t SIN10[10] = { 0, 178, 350, 512, 658, 784, 887, 962, 1008, 1024 };

static int32_t sin_q10(unsigned deg)
{
    deg %= 360u;
    int sign = 1;
    if (deg >= 180u) { deg -= 180u; sign = -1; }
    if (deg > 90u) deg = 180u - deg;
    unsigned i = deg / 10u, r = deg % 10u;
    int32_t v = (i >= 9u) ? 1024 : (SIN10[i] + ((SIN10[i + 1u] - SIN10[i]) * (int32_t)r) / 10);
    return sign * v;
}

static int32_t cos_q10(unsigned deg)
{
    return sin_q10(deg + 90u);
}

static void put_px(int x, int y, uint16_t col)
{
    if (x >= 96 && x < 159 && y >= 18 && y < 79)
        gfx_fill((unsigned)x, (unsigned)y, 1u, 1u, col);
}

static void draw_line(int x0, int y0, int x1, int y1, uint16_t col)
{
    int dx = x1 > x0 ? x1 - x0 : x0 - x1;
    int sx = x0 < x1 ? 1 : -1;
    int dy = -(y1 > y0 ? y1 - y0 : y0 - y1);
    int sy = y0 < y1 ? 1 : -1;
    int err = dx + dy;
    for (;;) {
        put_px(x0, y0, col);
        if (x0 == x1 && y0 == y1) break;
        int e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
    }
}

static void draw_circle(int cx, int cy, int r, uint16_t col)
{
    int x = r, y = 0, err = 1 - x;
    while (x >= y) {
        put_px(cx + x, cy + y, col); put_px(cx + y, cy + x, col);
        put_px(cx - y, cy + x, col); put_px(cx - x, cy + y, col);
        put_px(cx - x, cy - y, col); put_px(cx - y, cy - x, col);
        put_px(cx + y, cy - x, col); put_px(cx + x, cy - y, col);
        y++;
        if (err < 0) err += 2 * y + 1;
        else { x--; err += 2 * (y - x) + 1; }
    }
}

static void draw_radar(const struct pkt_item *p, int have_brg, unsigned brg_deg, unsigned meters10)
{
    gfx_fill(96u, 17u, 64u, 62u, UI_BG);
    draw_circle(CX, CY, RAD_R, UI_RULE);
    gfx_fill(CX - 3u, CY, 7u, 1u, UI_OK);
    gfx_fill(CX, CY - 3u, 1u, 7u, UI_OK);

    unsigned moving = (H->my_fix && H->my_kmh10 >= 30u); /* >= 3.0 km/h */
    unsigned rot = (H->cfg.radar_mode && moving) ? H->my_course : 0u;

    static const char CARD[4] = { 'N', 'E', 'S', 'W' };
    for (unsigned c = 0u; c < 4u; ++c) {
        unsigned a = (c * 90u + 360u - rot) % 360u;
        int lx = CX + (int)(sin_q10(a) * (RAD_R + 4) / 1024) - 2;
        int ly = CY - (int)(cos_q10(a) * (RAD_R + 4) / 1024) - 3;
        if (lx < 96) lx = 96;
        if (lx > 153) lx = 153;
        if (ly < 18) ly = 18;
        if (ly > 70) ly = 70;
        char ch[2] = { CARD[c], 0 };
        gfx_text((unsigned)lx, (unsigned)ly, ch, 1u, 1u, c == 0u ? UI_DANGER : UI_DIM, UI_BG);
    }

    int32_t scale_m10 = (int32_t)ZOOM_KM[H->map_zoom] * 100u;
    if (H->my_fix) {
        for (unsigned i = 0u; i < H->pkt_count; ++i) {
            const struct pkt_item *o = &H->pkt[i];
            if (!o->has_pos || o == p) continue;
            unsigned om, ob;
            const char *opt;
            if (!hub_range_bearing(o->lat, o->lon, &om, &ob, &opt)) continue;
            if ((int32_t)om > scale_m10) continue;
            unsigned rel = (ob + 360u - rot) % 360u;
            int rpx = (int)((int32_t)om * (RAD_R - 2) / scale_m10);
            int ox = CX + (int)(sin_q10(rel) * rpx / 1024);
            int oy = CY - (int)(cos_q10(rel) * rpx / 1024);
            gfx_fill((unsigned)(ox - 1), (unsigned)(oy - 1), 2u, 2u, UI_DIM);
        }
    }

    if (have_brg) {
        unsigned rel = (brg_deg + 360u - rot) % 360u;
        int rpx = ((int32_t)meters10 >= scale_m10) ? (RAD_R - 2) : (int)((int32_t)meters10 * (RAD_R - 2) / scale_m10);
        if (rpx < 4) rpx = 4;
        int tx = CX + (int)(sin_q10(rel) * rpx / 1024);
        int ty = CY - (int)(cos_q10(rel) * rpx / 1024);
        draw_line(CX, CY, tx, ty, UI_ACCENT);
        gfx_fill((unsigned)(tx - 1), (unsigned)(ty - 1), 3u, 3u, UI_ACCENT);
    }
}

static void draw_detail(void)
{
    if (!H->pkt_count) return;
    if (H->sel >= H->pkt_count) H->sel = 0u;
    const struct pkt_item *p = &H->pkt[H->sel];

    hub_title(p->call);
    gfx_fill(0u, 17u, 96u, 62u, UI_BG);

    char b[28], *e;
    static const char *const KNAME[4] = { "POS ", "MSG ", "STS ", "OUT " };
    e = hub_str(b, KNAME[p->kind & 3u]);
    e = hub_put_age(e, p->heard_tick);
    gfx_text(UI_LEFT, 19u, b, 14u, 1u, UI_HINT, UI_BG);

    unsigned m10 = 0u, deg = 0u;
    const char *pt = "";
    int have_brg = p->has_pos ? hub_range_bearing(p->lat, p->lon, &m10, &deg, &pt) : 0;

    if (have_brg) {
        if (m10 < 100u) {
            e = hub_num(b, m10 * 10u, 1u);
            e = hub_str(e, " m");
        } else {
            unsigned t = m10 / 10u;
            e = hub_num(b, t / 10u, 1u);
            *e++ = '.';
            e = hub_num(e, t % 10u, 1u);
            e = hub_str(e, " km");
        }
        gfx_text(UI_LEFT, 29u, b, 15u, 1u, UI_OK, UI_BG);

        e = hub_num(b, deg, 3u);
        e = hub_str(e, " DEG ");
        hub_str(e, pt);
        gfx_text(UI_LEFT, 39u, b, 15u, 1u, UI_ACCENT, UI_BG);
    } else {
        gfx_text(UI_LEFT, 29u, p->has_pos ? "NO GPS FIX" : "NO POS", 15u, 1u, UI_DIM, UI_BG);
        gfx_text(UI_LEFT, 39u, "---", 15u, 1u, UI_DIM, UI_BG);
    }

    if (p->has_pos) {
        hub_fmt_coord(b, p->lat, 2u, 'N', 'S');
        gfx_text(UI_LEFT, 49u, b, 15u, 1u, UI_TEXT, UI_BG);
        hub_fmt_coord(b, p->lon, 3u, 'E', 'W');
        gfx_text(UI_LEFT, 59u, b, 15u, 1u, UI_TEXT, UI_BG);
    } else {
        gfx_text(UI_LEFT, 49u, "NO COORD", 15u, 1u, UI_DIM, UI_BG);
        gfx_text(UI_LEFT, 59u, "", 15u, 1u, UI_DIM, UI_BG);
    }

    unsigned moving = (H->my_fix && H->my_kmh10 >= 30u);
    e = hub_str(b, H->cfg.radar_mode ? (moving ? "C-UP " : "C*LK ") : "N-UP ");
    *e++ = 'R';
    e = hub_num(e, ZOOM_KM[H->map_zoom], 1u);
    hub_str(e, "K");
    gfx_text(UI_LEFT, 69u, b, 15u, 1u, UI_DIM, UI_BG);

    draw_radar(p, have_brg, deg, m10);
    gfx_fill(0u, 80u, H9_WIDTH, 1u, UI_RULE);

    /* Wrapped message / comment lines */
    const char *txt = p->text[0] ? p->text : "(NO TEXT)";
    unsigned pos = 0u;
    for (unsigned line = 0u; line < 3u; ++line) {
        char row[27];
        unsigned k = 0u;
        while (txt[pos] && k < 26u) row[k++] = txt[pos++];
        row[k] = 0;
        hub_line(83u + line * 9u, row, UI_TEXT, UI_BG);
    }
    hub_line(110u, "U/D ZOOM 5 N/C MNU REPLY  ", UI_HINT, UI_BG);
    hub_draw_tabs(TAB_NONE);
}

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)self;
    hub_open();
    draw_detail();
    gfx_wait_release();
    uint32_t last_draw = HUB_TICK;

    for (;;) {
        h9_delay(2u);
        int chg = hub_poll_ring();
        if (chg || (uint32_t)(HUB_TICK - last_draw) >= 100u) {
            last_draw = HUB_TICK;
            draw_detail();
        }

        unsigned key = h9_key_ramp(&H->keys, h9_key(), HUB_TICK, 1u);
        if (!key) continue;

        if (key == H9_KEY_BACK) {
            if (hub_go(api, MOD_RX)) return 0;
            return 0;
        }
        if (hub_handle_tab(api, key, TAB_NONE)) return 0;

        if (key == H9_KEY_UP && H->map_zoom > 0u) {
            H->map_zoom--;
            draw_detail();
        } else if (key == H9_KEY_DOWN && H->map_zoom + 1u < ZOOMS) {
            H->map_zoom++;
            draw_detail();
        } else if (key == KEY_5) {
            H->cfg.radar_mode ^= 1u;
            draw_detail();
        } else if (key == H9_KEY_MENU && H->pkt_count) {
            hub_str(H->draft_to, H->pkt[H->sel].call);
            H->draft_msg[0] = 0;
            H->draft_valid = 1u;
            H->send_mode = SEND_MSG;
            if (hub_go(api, MOD_TX)) return 0;
        }
    }
}
