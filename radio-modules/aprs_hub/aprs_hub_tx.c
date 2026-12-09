/* .APRS TX: 2 SEND tab — 3 manual send modes (GPS READY, MESSAGE, 5 SAVED POS)
 * triggered ONLY by manual MENU or side PTT press. Zero automatic TX. */
#include "aprs_hub.h"
#include "aprs_tx.h"

void *memset(void *dst, int value, unsigned n);

enum { M_GPS = 0, M_MSG = 1, M_POS = 2 };
enum { R_TO = 0, R_MSG = 1, R_Q1 = 2, R_Q2 = 3, R_GO = 4, MSG_ROWS = 5 };

static void put3(char *o, unsigned v)
{
    o[0] = (char)('0' + (v / 100u) % 10u);
    o[1] = (char)('0' + (v / 10u) % 10u);
    o[2] = (char)('0' + v % 10u);
}

static void record_sent(const char *to, const char *text, unsigned id)
{
    unsigned lim = (H->pkt_count < HUB_PKTS) ? H->pkt_count : (HUB_PKTS - 1u);
    for (unsigned i = lim; i > 0u; --i)
        H->pkt[i] = H->pkt[i - 1u];
    struct pkt_item *m = &H->pkt[0];
    memset(m, 0, sizeof *m);
    unsigned i = 0u;
    for (; i + 1u < HUB_CALL && to[i]; ++i) m->call[i] = to[i];
    m->call[i] = 0;
    for (i = 0u; i + 1u < HUB_TEXT && text[i]; ++i) m->text[i] = text[i];
    m->text[i] = 0;
    m->heard_tick = HUB_TICK;
    m->kind = PKT_SENT;
    m->msg_id = (uint8_t)id;
    if (H->pkt_count < HUB_PKTS) H->pkt_count++;
}

static int run_tx(const char *info, char status_out[28], uint16_t *status_col)
{
    if (H->cfg.call[0] == 0) {
        hub_str(status_out, "NO CALLSIGN");
        *status_col = UI_DANGER;
        return 0;
    }
    if (!hub_tx_allowed(H->cfg.freq)) {
        hub_str(status_out, "BAND 144-148/430-440");
        *status_col = UI_DANGER;
        return 0;
    }
    uint8_t kiss[APRS_TX_KISS_MAX];
    const char *path = H->cfg.path_idx < 3u ? hub_path_str(H->cfg.path_idx) : 0;
    unsigned klen = aprs_tx_kiss(kiss, H->cfg.call, APRS_TX_DEST, path, info);
    if (!klen) {
        hub_str(status_out, "BAD CALL/TEXT");
        *status_col = UI_DANGER;
        return 0;
    }

    hub_line(105u, "TX...", UI_ACCENT, UI_BG);
    uint8_t prev_skip = HUB_SKIP_RELOAD;
    uint8_t prev_shift = HUB_SHIFT_MODE;
    uint8_t prev_talk = HUB_TALKAROUND;

    HUB_SKIP_RELOAD = 1u;
    HUB_SHIFT_MODE = 0u;
    HUB_TALKAROUND = 0u;
    HUB_MOD = 0u;
    HUB_BAND = (uint8_t)(H->cfg.freq > 29999999u);
    HUB_RX_FREQ = H->cfg.freq;
    HUB_TX_FREQ = H->cfg.freq;

    hub_kiss_tx(kiss, klen);

    HUB_SKIP_RELOAD = prev_skip;
    HUB_SHIFT_MODE = prev_shift;
    HUB_TALKAROUND = prev_talk;
    hub_tune_rx(H->cfg.freq, H->mon_on);

    char *p = hub_str(status_out, "TX SENT ");
    hub_freq_short(p, H->cfg.freq);
    *status_col = UI_OK;
    return 1;
}

static void draw_send(unsigned msg_row, int editing, int is_status, const char *status_msg, uint16_t status_col)
{
    char b[32], *p;
    hub_title("APRS SEND");
    gfx_fill(0u, 17u, H9_WIDTH, 86u, UI_BG);

    static const char *const MODES[3] = { "1/3 GPS POS [7:MODE]", "2/3 MESSAGE [7:MODE]", "3/3 SAVED   [7:MODE]" };
    hub_line(19u, MODES[H->send_mode % 3u], UI_HINT, UI_BG);

    if (H->send_mode == M_GPS) {
        gfx_fill(3u, 31u, 154u, 18u, H->my_fix ? UI_OK : 0x2104u);
        gfx_text(10u, 36u, H->my_fix ? "GPS READY - PTT/MNU" : "GPS WAIT (NO FIX)  ",
                 19u, 1u, H->my_fix ? UI_BG : UI_ACCENT, H->my_fix ? UI_OK : 0x2104u);

        if (H->my_fix) {
            p = hub_str(b, H->gps_lat_str);
            *p++ = ' ';
            hub_str(p, H->gps_lon_str);
            hub_line(54u, b, UI_TEXT, UI_BG);

            p = hub_str(b, "SPD ");
            p = hub_num(p, (H->my_kmh10 + 5u) / 10u, 1u);
            p = hub_str(p, " CRS ");
            hub_num(p, H->my_course, 3u);
            hub_line(65u, b, UI_TEXT, UI_BG);
        } else {
            hub_line(54u, "WAITING GPS FIX", UI_DIM, UI_BG);
            hub_line(65u, "7: SWITCH TO MSG/SAVED", UI_DIM, UI_BG);
        }
        p = hub_str(b, H->cfg.call[0] ? H->cfg.call : "NO CALL");
        *p++ = ' ';
        p = hub_str(p, hub_symbol_name(H->cfg.symbol_idx));
        hub_line(78u, b, UI_DIM, UI_BG);
        hub_line(89u, H->cfg.comment, UI_TEXT, UI_BG);
    } else if (H->send_mode == M_MSG) {
        for (unsigned i = 0u; i < MSG_ROWS; ++i) {
            unsigned y = 31u + i * 14u;
            int sel = (i == msg_row);
            int ed = (editing && sel);
            uint16_t bg = ed ? UI_EDIT : sel ? UI_ACCENT : UI_BG;
            uint16_t fg = (ed || sel) ? UI_BG : UI_TEXT;
            if (i == R_TO) {
                p = hub_str(b, is_status ? "TYP STATUS (5:MSG)" : "TO  ");
                if (!is_status) {
                    p = hub_str(p, H->draft_to[0] ? H->draft_to : "-");
                    if (ed) { *p++ = '_'; *p = 0; }
                }
            } else if (i == R_MSG) {
                p = hub_str(b, "MSG ");
                unsigned len = 0u;
                while (H->draft_msg[len]) ++len;
                const char *v = (len > 19u) ? (H->draft_msg + len - 19u) : H->draft_msg;
                p = hub_str(p, v[0] || ed ? v : "-");
                if (ed) { *p++ = '_'; *p = 0; }
            } else if (i == R_Q1) {
                hub_str(b, "QCK QSL 73");
            } else if (i == R_Q2) {
                p = hub_str(b, "QCK ");
                hub_str(p, H->cfg.comment);
            } else {
                hub_str(b, "SEND NOW (OR PRESS PTT)");
                if (!sel) fg = UI_OK;
            }
            hub_line(y, b, fg, bg);
        }
    } else {
        for (unsigned i = 0u; i < HUB_PRESETS; ++i) {
            unsigned y = 31u + i * 14u;
            int sel = (i == H->preset_sel);
            uint16_t bg = sel ? UI_ACCENT : UI_BG;
            const struct preset_pos *pr = &H->cfg.presets[i];
            p = hub_num(b, i + 1u, 1u);
            *p++ = ' ';
            p = hub_str(p, pr->name);
            *p++ = ' ';
            if (pr->valid) {
                p += hub_fmt_coord(p, pr->lat, 2u, 'N', 'S');
                *p++ = ' ';
                hub_fmt_coord(p, pr->lon, 3u, 'E', 'W');
            } else {
                hub_str(p, "[EMPTY]");
            }
            hub_line(y, b, sel ? UI_BG : (pr->valid ? UI_TEXT : UI_DIM), bg);
        }
    }

    hub_pad(b, hub_str(b, status_msg), 26u);
    hub_line(104u, b, status_col, UI_BG);
    if (editing)
        hub_line(UI_FOOT_Y, "0-9 TYPE  BK DEL  MNU OK  ", UI_HINT, UI_BG);
    else
        hub_draw_tabs(TAB_SEND);
}

static void send_pos_packet(const char *lat_s, const char *lon_s, int include_spd, char status[28], uint16_t *scol)
{
    char info[80];
    unsigned n = 0u;
    info[n++] = '!';
    for (unsigned i = 0u; lat_s[i]; ++i) info[n++] = lat_s[i];
    info[n++] = '/';
    for (unsigned i = 0u; lon_s[i]; ++i) info[n++] = lon_s[i];
    info[n++] = hub_symbol_char(H->cfg.symbol_idx);
    if (include_spd) {
        unsigned kt = (H->my_knots10 + 5u) / 10u;
        if (kt >= 1u) {
            put3(info + n, H->my_course == 0u ? 360u : H->my_course);
            n += 3u;
            info[n++] = '/';
            put3(info + n, kt > 999u ? 999u : kt);
            n += 3u;
        }
    }
    if (H->cfg.comment[0]) {
        info[n++] = ' ';
        for (unsigned i = 0u; H->cfg.comment[i] && n + 1u < sizeof info; ++i)
            info[n++] = H->cfg.comment[i];
    }
    info[n] = 0;
    run_tx(info, status, scol);
}

static void trigger_send(int is_status, char status[28], uint16_t *scol)
{
    if (H->send_mode == M_GPS) {
        if (!H->my_fix) {
            hub_str(status, "GPS NOT READY YET");
            *scol = UI_DANGER;
            return;
        }
        send_pos_packet(H->gps_lat_str, H->gps_lon_str, 1, status, scol);
    } else if (H->send_mode == M_POS) {
        const struct preset_pos *pr = &H->cfg.presets[H->preset_sel];
        if (!pr->valid) {
            hub_str(status, "SLOT EMPTY (9:SAVE GPS)");
            *scol = UI_DANGER;
            return;
        }
        char ls[10], lons[10];
        hub_latlon_to_aprs(pr->lat, pr->lon, ls, lons);
        send_pos_packet(ls, lons, 0, status, scol);
    } else {
        if (!H->draft_msg[0]) {
            hub_str(status, "ENTER A MESSAGE FIRST");
            *scol = UI_DANGER;
            return;
        }
        char info[APRS_TX_INFO_MAX + 1];
        unsigned n = 0u;
        if (is_status) {
            info[n++] = '>';
            for (unsigned i = 0u; H->draft_msg[i] && n < APRS_TX_INFO_MAX; ++i)
                info[n++] = H->draft_msg[i];
            info[n] = 0;
            run_tx(info, status, scol);
        } else {
            if (!H->draft_to[0]) {
                hub_str(status, "ENTER RECIPIENT (TO)");
                *scol = UI_DANGER;
                return;
            }
            info[n++] = ':';
            unsigned k = 0u;
            for (; k < 9u && H->draft_to[k]; ++k) info[n++] = H->draft_to[k];
            for (; k < 9u; ++k) info[n++] = ' ';
            info[n++] = ':';
            for (k = 0u; H->draft_msg[k] && n + 4u < APRS_TX_INFO_MAX; ++k)
                info[n++] = H->draft_msg[k];
            info[n++] = '{';
            unsigned id = (H->msg_id % 99u) + 1u;
            char *end = hub_num(info + n, id, 1u);
            *end = 0;
            if (run_tx(info, status, scol)) {
                H->msg_id = (uint8_t)id;
                record_sent(H->draft_to, H->draft_msg, id);
                H->draft_msg[0] = 0;
            }
        }
    }
}

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)self;
    hub_open();
    if (!H->draft_valid) {
        hub_str(H->draft_to, (H->pkt_count && H->sel < H->pkt_count) ? H->pkt[H->sel].call : "ALL");
        H->draft_valid = 1u;
    }

    unsigned msg_row = H->draft_to[0] ? R_MSG : R_TO;
    int editing = 0, is_status = 0;
    struct hub_edit ed;
    char status[28];
    uint16_t scol = UI_DIM;
    hub_str(status, H->send_mode == M_POS ? "9:SAVE GPS  MNU/PTT:TX" : "PTT OR MNU: SEND PACKET");

    draw_send(msg_row, editing, is_status, status, scol);
    gfx_wait_release();
    uint32_t last_draw = HUB_TICK;

    for (;;) {
        h9_delay(2u);
        int chg = hub_poll_ring();
        if (chg || (uint32_t)(HUB_TICK - last_draw) >= 100u) {
            last_draw = HUB_TICK;
            draw_send(msg_row, editing, is_status, status, scol);
        }

        if (!editing && hub_ptt_edge()) {
            trigger_send(is_status, status, &scol);
            draw_send(msg_row, editing, is_status, status, scol);
            continue;
        }

        unsigned key = h9_key_ramp(&H->keys, h9_key(), HUB_TICK, editing ? 0u : 1u);
        if (!key) continue;

        if (editing) {
            if (key >= KEY_0 && key <= KEY_9) {
                hub_edit_digit(&ed, key - KEY_0, HUB_TICK);
            } else if (key == H9_KEY_BACK) {
                hub_edit_back(&ed);
            } else if (key == H9_KEY_MENU || key == H9_KEY_UP || key == H9_KEY_DOWN) {
                editing = 0;
                if (key == H9_KEY_MENU) msg_row = (msg_row == R_TO) ? R_MSG : R_GO;
            }
            draw_send(msg_row, editing, is_status, status, scol);
            continue;
        }

        if (key == H9_KEY_BACK) {
            if (hub_go(api, MOD_RX)) return 0;
            return 0;
        }
        if (hub_handle_tab(api, key, TAB_SEND)) return 0;

        if (key == KEY_7) {
            H->send_mode = (uint8_t)((H->send_mode + 1u) % 3u);
            hub_str(status, H->send_mode == M_POS ? "9:SAVE GPS  MNU/PTT:TX" : "PTT OR MNU: SEND PACKET");
            scol = UI_DIM;
            draw_send(msg_row, editing, is_status, status, scol);
        } else if (H->send_mode == M_GPS) {
            if (key == H9_KEY_MENU) {
                trigger_send(0, status, &scol);
                draw_send(msg_row, editing, is_status, status, scol);
            }
        } else if (H->send_mode == M_MSG) {
            if (key == H9_KEY_UP) {
                msg_row = msg_row ? msg_row - 1u : MSG_ROWS - 1u;
                draw_send(msg_row, editing, is_status, status, scol);
            } else if (key == H9_KEY_DOWN) {
                msg_row = (msg_row + 1u) % MSG_ROWS;
                draw_send(msg_row, editing, is_status, status, scol);
            } else if (key == KEY_5 && msg_row == R_TO) {
                is_status ^= 1;
                draw_send(msg_row, editing, is_status, status, scol);
            } else if (key == H9_KEY_MENU) {
                if (msg_row == R_TO && !is_status) {
                    hub_edit_init(&ed, H->draft_to, 9u, 1);
                    editing = 1;
                } else if (msg_row == R_MSG) {
                    hub_edit_init(&ed, H->draft_msg, HUB_TEXT - 1u, 0);
                    editing = 1;
                } else if (msg_row == R_Q1) {
                    hub_str(H->draft_msg, "QSL 73");
                    msg_row = R_GO;
                } else if (msg_row == R_Q2) {
                    hub_str(H->draft_msg, H->cfg.comment);
                    msg_row = R_GO;
                } else if (msg_row == R_GO) {
                    trigger_send(is_status, status, &scol);
                }
                draw_send(msg_row, editing, is_status, status, scol);
            }
        } else { /* M_PRESET */
            if (key == H9_KEY_UP) {
                H->preset_sel = H->preset_sel ? (uint8_t)(H->preset_sel - 1u) : (uint8_t)(HUB_PRESETS - 1u);
                draw_send(msg_row, editing, is_status, status, scol);
            } else if (key == H9_KEY_DOWN) {
                H->preset_sel = (uint8_t)((H->preset_sel + 1u) % HUB_PRESETS);
                draw_send(msg_row, editing, is_status, status, scol);
            } else if (key == KEY_9) {
                if (!H->my_fix) {
                    hub_str(status, "NEED GPS FIX TO SAVE");
                    scol = UI_DANGER;
                    draw_send(msg_row, editing, is_status, status, scol);
                } else {
                    struct preset_pos *pr = &H->cfg.presets[H->preset_sel];
                    pr->lat = H->my_lat;
                    pr->lon = H->my_lon;
                    pr->valid = 1u;
                    H->cfg_action = CFG_OP_SAVE;
                    H->cfg_return = PAGE_TX;
                    if (hub_go(api, MOD_CFG)) return 0;
                    hub_str(status, "SAVED IN RAM");
                    scol = UI_OK;
                    draw_send(msg_row, editing, is_status, status, scol);
                }
            } else if (key == H9_KEY_MENU) {
                trigger_send(0, status, &scol);
                draw_send(msg_row, editing, is_status, status, scol);
            }
        }
    }
}
