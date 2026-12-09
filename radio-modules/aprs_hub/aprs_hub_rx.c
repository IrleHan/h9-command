/* APRS (menu entry): 1 RX tab — popup-free incoming packet list with live GPS
 * status, bird's-eye distance/bearing, and silent RX tuning. */
#include "aprs_hub.h"

enum { ROW_Y = 20u, ROW_H = 13u, ROWS = 6u, PREV_Y = 99u, INFO_Y = 109u };

static unsigned filtered_indices(uint8_t out[HUB_PKTS])
{
    unsigned n = 0u;
    for (unsigned i = 0u; i < H->pkt_count; ++i) {
        uint8_t k = H->pkt[i].kind;
        if (H->filter_mode == FLT_MSG && k != PKT_MSG && k != PKT_SENT) continue;
        if (H->filter_mode == FLT_POS && k != PKT_POS) continue;
        out[n++] = (uint8_t)i;
    }
    return n;
}

static void draw_row(unsigned slot, unsigned row, const struct pkt_item *p, int sel)
{
    (void)slot;
    unsigned y = ROW_Y + row * ROW_H;
    uint16_t bg = sel ? UI_ACCENT : UI_BG;
    gfx_fill(0u, y, H9_WIDTH, ROW_H, bg);
    if (!p) return;

    char b[20];
    uint16_t fg = sel ? UI_BG : (p->kind == PKT_MSG ? UI_OK : p->kind == PKT_SENT ? UI_HINT : UI_TEXT);
    gfx_text(3u, y + 2u, p->call, HUB_CALL, 1u, fg, bg);

    static const char KTAG[4] = { 'P', 'M', 'S', '>' };
    b[0] = KTAG[p->kind & 3u];
    b[1] = ' ';
    char *e = hub_put_age(b + 2, p->heard_tick);
    gfx_text(64u, y + 2u, b, (unsigned)(e - b), 1u, sel ? UI_BG : UI_DIM, bg);

    if (p->kind == PKT_SENT) {
        const char *st = p->acked ? "ACK" : p->rejected ? "REJ" : "SENT";
        uint16_t sc = sel ? UI_BG : p->acked ? UI_OK : p->rejected ? UI_DANGER : UI_DIM;
        unsigned sl = p->acked || p->rejected ? 3u : 4u;
        gfx_text(H9_WIDTH - 3u - sl * 6u, y + 2u, st, sl, 1u, sc, bg);
    } else if (p->has_pos && H->my_fix) {
        e = hub_put_dist(b, p->lat, p->lon);
        unsigned len = (unsigned)(e - b);
        gfx_text(H9_WIDTH - 3u - len * 6u, y + 2u, b, len, 1u, sel ? UI_BG : UI_OK, bg);
    } else if (p->has_pos) {
        gfx_text(H9_WIDTH - 3u - 18u, y + 2u, "POS", 3u, 1u, sel ? UI_BG : UI_DIM, bg);
    }
}

static void draw_list(void)
{
    uint8_t idx[HUB_PKTS];
    unsigned count = filtered_indices(idx);
    if (count && H->sel >= count) H->sel = (uint8_t)(count - 1u);
    if (!count) H->sel = H->top = 0u;
    if (H->sel < H->top) H->top = H->sel;
    if (H->sel >= H->top + ROWS) H->top = (uint8_t)(H->sel - ROWS + 1u);

    hub_title("APRS RX");
    if (!count) {
        gfx_fill(0u, 17u, H9_WIDTH, INFO_Y - 17u, UI_BG);
        hub_line(46u, "NO PACKETS HEARD YET", UI_ACCENT, UI_BG);
        hub_line(60u, "2 SEND  3 FREQ  4 SETUP", UI_DIM, UI_BG);
    } else {
        gfx_fill(0u, 17u, H9_WIDTH, ROW_Y - 17u, UI_BG);
        for (unsigned r = 0u; r < ROWS; ++r) {
            unsigned vi = H->top + r;
            draw_row(vi, r, vi < count ? &H->pkt[idx[vi]] : 0, vi < count && vi == H->sel);
        }
        gfx_fill(0u, ROW_Y + ROWS * ROW_H, H9_WIDTH, PREV_Y - (ROW_Y + ROWS * ROW_H), UI_BG);
        const struct pkt_item *cur = &H->pkt[idx[H->sel]];
        hub_line(PREV_Y, cur->text[0] ? cur->text : "(NO COMMENT)", UI_TEXT, UI_BG);
    }

    char info[28];
    char *p = hub_str(info, "FLT:");
    p = hub_str(p, H->filter_mode == FLT_MSG ? "MSG " : H->filter_mode == FLT_POS ? "POS " : "ALL ");
    p = hub_str(p, "SPK:");
    p = hub_str(p, H->mon_on ? "MON  " : "MUTE ");
    p = hub_str(p, count ? "MNU:DET" : "0:SPK  ");
    hub_pad(info, p, 26u);
    hub_line(INFO_Y, info, UI_DIM, UI_BG);
    hub_draw_tabs(TAB_RX);
}

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)self;
    int fresh = hub_open();

    if (fresh && !H->cfg_loaded) {
        H->cfg_action = CFG_OP_LOAD;
        H->cfg_return = PAGE_RX;
        if (hub_go(api, MOD_CFG)) return 0;
        H->cfg_loaded = 1u;
    }

    if (fresh) {
        if (H9_HAS_MESSAGES) {
            unsigned r = H9_MSG_ROUTE;
            if (r == H9_MSG_NEW || r == H9_MSG_DRAFT) {
                H->send_mode = SEND_MSG;
                if (hub_go(api, MOD_TX)) return 0;
            } else if (r == H9_MSG_INBOX || r == H9_MSG_SENT) {
                H->filter_mode = FLT_MSG;
            }
        }
        hub_tune_rx(H->cfg.freq, H->mon_on);
    }

    draw_list();
    gfx_wait_release();
    uint32_t last_draw = HUB_TICK;

    for (;;) {
        h9_delay(2u);
        int chg = hub_poll_ring();
        if (chg || (uint32_t)(HUB_TICK - last_draw) >= 100u) {
            last_draw = HUB_TICK;
            draw_list();
        }

        unsigned key = h9_key_ramp(&H->keys, h9_key(), HUB_TICK, 1u);
        if (!key) continue;

        if (key == H9_KEY_BACK) {
            hub_exit_radio();
            gfx_wait_release();
            return 0;
        }
        if (hub_handle_tab(api, key, TAB_RX)) return 0;

        uint8_t idx[HUB_PKTS];
        unsigned count = filtered_indices(idx);

        if (key == KEY_5) {
            H->filter_mode = (uint8_t)((H->filter_mode + 1u) % 3u);
            H->sel = H->top = 0u;
            draw_list();
        } else if (key == KEY_0) {
            H->mon_on ^= 1u;
            hub_speaker(H->mon_on);
            draw_list();
        } else if (count && key == H9_KEY_UP) {
            H->sel = (H->sel > 0u) ? (uint8_t)(H->sel - 1u) : (uint8_t)(count - 1u);
            draw_list();
        } else if (count && key == H9_KEY_DOWN) {
            H->sel = (uint8_t)((H->sel + 1u) % count);
            draw_list();
        } else if (count && key == H9_KEY_MENU) {
            H->sel = idx[H->sel];
            H->filter_mode = FLT_ALL;
            if (hub_go(api, MOD_RAD)) return 0;
        }
    }
}
