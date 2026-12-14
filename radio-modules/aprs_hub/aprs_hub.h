/* Shared RAM layout and API for the 4-module English APRS Hub. */
#ifndef APRS_HUB_H
#define APRS_HUB_H

#include <stdint.h>
#include "h9mod.h"
#include "app_theme.h"
#include "key_ramp.h"

#define HUB_TICK        (*(const volatile uint32_t *)0x1D8B0u)
#define HUB_MOD         (*(volatile uint8_t *)(0x11AD0u + 37u))
#define HUB_RX_FREQ     (*(volatile uint32_t *)0x11C8Cu)
#define HUB_TX_FREQ     (*(volatile uint32_t *)0x11C9Cu)
#define HUB_SKIP_RELOAD (*(volatile uint8_t *)0x11AFDu)
#define HUB_BAND        (*(volatile uint8_t *)(0x11AD0u + 0x10CDu))
#define HUB_RF_ASLEEP   (*(const volatile uint8_t *)0x11B01u)
#define HUB_SPK_STATE   (*(const volatile uint8_t *)0x11B4Du)
#define HUB_BT_SPK      (*(const volatile uint8_t *)(0xC0F0u + 204u))
#define HUB_SHIFT_MODE  (*(volatile uint8_t *)0x12259u)
#define HUB_TALKAROUND  (*(volatile uint8_t *)0x12BBAu)
#define HUB_PTT_BYTE    (*(const volatile uint8_t *)0xC39Du)
#define HUB_MYCALL_MEM  ((const volatile uint8_t *)0xC4A1u)

#define HUB_RING        ((volatile uint8_t *)0x16634u)
#define HUB_RING_WRITE  (*(volatile uint16_t *)0x16E34u)
#define HUB_RING_READ   (*(volatile uint16_t *)0x16E36u)
#define HUB_RING_MASK   2047u

#define HUB_GPIOA_OUT   (*(volatile uint32_t *)0x1E5000u)
#define HUB_GPIOA_IN    (*(const volatile uint32_t *)0x1E5004u)
#define HUB_GPIOA_DIR   (*(volatile uint32_t *)0x1E5008u)
#define hub_refresh()   ((void (*)(unsigned))0x01E58E3Eu)(0u)

#define HUB_NOR_READY   (*(const volatile uint16_t *)0x12234u == 0x5AA5u)

enum {
    HUB_PKTS = 8u,
    HUB_PRESETS = 5u,
    HUB_CALL = 10u,
    HUB_TEXT = 32u,
    HUB_COMMENT = 28u,
    HUB_FRAME_MAX = 124u,
    HUB_NMEA_MAX = 96u,
    HUB_MIN_RX = 1800000u,
    HUB_MAX_RX = 60000000u,
    HUB_DEF_FREQ = 14480000u,
    HUB_TX_ON = 0x4000u
};

enum {
    KEY_0 = 2, KEY_1 = 3, KEY_2 = 4, KEY_3 = 5, KEY_4 = 6,
    KEY_5 = 7, KEY_6 = 8, KEY_7 = 9, KEY_8 = 10, KEY_9 = 11, KEY_HASH = 20
};

enum { PKT_POS = 0, PKT_MSG = 1, PKT_STS = 2, PKT_SENT = 3 };
enum { FLT_ALL = 0, FLT_MSG = 1, FLT_POS = 2 };
enum { TAB_RX = 0, TAB_SEND = 1, TAB_FRQ = 2, TAB_CFG = 3, TAB_NONE = 4 };
enum { SEND_GPS = 0, SEND_MSG = 1, SEND_PRESET = 2 };
enum { CFG_OP_UI = 0, CFG_OP_LOAD = 1, CFG_OP_SAVE = 2 };
enum { PAGE_RX = 0, PAGE_RAD = 1, PAGE_TX = 2, PAGE_CFG = 3 };

struct saved_radio {
    uint32_t rx_freq, tx_freq, gpio_out, gpio_dir;
    uint16_t regs[15];
    uint8_t mod, band, shift_mode, skip_reload, talkaround, spk, saved, bt_spk;
};

struct preset_pos {
    char name[8];
    int32_t lat;   /* hundredths of a minute, N positive */
    int32_t lon;   /* hundredths of a minute, E positive */
    uint8_t valid;
    uint8_t pad[3];
};

struct aprs_cfg {
    char call[HUB_CALL];
    char comment[HUB_COMMENT];
    uint32_t freq;
    uint8_t symbol_idx;
    uint8_t path_idx;
    uint8_t radar_mode; /* 0 = NORTH-UP, 1 = COURSE-UP */
    uint8_t pad;
    struct preset_pos presets[HUB_PRESETS];
};

struct pkt_item {
    int32_t lat, lon;
    uint32_t heard_tick;
    char call[HUB_CALL];
    char text[HUB_TEXT];
    uint8_t kind, has_pos, acked, rejected, msg_id, pad[3];
};

struct hub_edit {
    char *buf;
    uint8_t max, caps_call, digit, len;
    uint32_t tick;
};

struct aprs_hub {
    uint32_t magic;
    struct saved_radio home;
    struct aprs_cfg cfg;
    struct pkt_item pkt[HUB_PKTS];
    int32_t my_lat, my_lon;
    uint32_t gps_tick, rx_count, rx_flash;
    uint16_t my_course, my_kmh10, my_knots10;
    uint16_t frame_len;
    uint8_t pkt_count, sel, top, filter_mode;
    uint8_t mon_on, my_fix, gps_seen, switching;
    uint8_t escape, nmea_len, cfg_loaded, cfg_action;
    uint8_t cfg_return, cfg_tab, send_mode, preset_sel;
    uint8_t map_zoom, msg_id, draft_valid, cfg_status;
    uint8_t ptt_stable, ptt_prev, frame_cmd, pad;
    char gps_lat_str[10];
    char gps_lon_str[10];
    char draft_to[HUB_CALL];
    char draft_msg[HUB_TEXT];
    uint8_t frame[HUB_FRAME_MAX];
    char nmea[HUB_NMEA_MAX];
    struct h9_key_ramp keys;
};

#define APRS_HUB_SLOT 0x440u
#define APRS_HUB_ADDR (H9_SHARED_TOP - APRS_HUB_SLOT)
#define H ((struct aprs_hub *)APRS_HUB_ADDR)
enum { APRS_HUB_MAGIC = 0x48554231u }; /* "HUB1" */

#define MOD_RX  ((const char *)"APRS")
#define MOD_RAD ((const char *)".APRS RAD")
#define MOD_TX  ((const char *)".APRS TX")
#define MOD_CFG ((const char *)".APRS CFG")

unsigned hub_read_reg(unsigned reg);
void hub_write_reg(unsigned reg, unsigned value);
void hub_retune(void);
void hub_filter(unsigned frequency);
void hub_af_select(unsigned mode);
void hub_speaker(unsigned on);
void hub_internal_spk(unsigned enabled);
void hub_wake(void);
void hub_kiss_tx(const uint8_t *buf, unsigned len);
void hub_scan_ptt(void);
void hub_nor_erase(uint32_t sector_index);
void hub_nor_prog(const void *src, uint32_t address, unsigned len);

int hub_open(void);
void hub_exit_radio(void);
void hub_set_mon(unsigned on);
void hub_tune_rx(uint32_t freq, unsigned mon_on);
int hub_go(const struct h9_api *api, const char *name);
int hub_poll_ring(void);
int hub_ptt_edge(void);

char *hub_str(char *out, const char *s);
char *hub_num(char *out, unsigned v, unsigned width);
char *hub_freq_str(char *out, uint32_t f10);
char *hub_freq_short(char *out, uint32_t f10);
void hub_pad(char *buf, char *end, unsigned width);
void hub_line(unsigned y, const char *text, uint16_t fg, uint16_t bg);
void hub_title(const char *title);
void hub_draw_tabs(unsigned cur);
int hub_handle_tab(const struct h9_api *api, unsigned key, unsigned cur);

void hub_offset(int32_t lat, int32_t lon, int32_t *east, int32_t *north);
int hub_range_bearing(int32_t lat, int32_t lon, unsigned *meters10, unsigned *deg, const char **pt);
char *hub_put_dist(char *out, int32_t lat, int32_t lon);
char *hub_put_age(char *out, uint32_t heard_tick);
unsigned hub_fmt_coord(char *out, int32_t val, unsigned deg_digits, char pos, char neg);
void hub_latlon_to_aprs(int32_t lat, int32_t lon, char lat_s[10], char lon_s[10]);

void hub_edit_init(struct hub_edit *e, char *buf, unsigned max, int caps_call);
void hub_edit_digit(struct hub_edit *e, unsigned digit, uint32_t now);
void hub_edit_back(struct hub_edit *e);

void hub_cfg_defaults(void);
int hub_tx_allowed(uint32_t freq);
char hub_symbol_char(unsigned idx);
const char *hub_symbol_name(unsigned idx);
const char *hub_path_str(unsigned idx);

#endif
