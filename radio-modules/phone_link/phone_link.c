/* PHONE LINK: Live Bluetooth LE KISS RF Transceiver Head for TD-H9.
 * Linked at 0x29F00 using API 5 helpers; zero .data/.bss, <= 8160 B. */
#include <stdint.h>
#include "app_theme.h"
#include "h9mod.h"
#include "ble-kiss/stream.h"

void *memcpy(void *dst, const void *src, unsigned n);
void *memset(void *dst, int value, unsigned n);

unsigned pl_read_reg(unsigned reg);
void pl_write_reg(unsigned reg, unsigned value);
void pl_retune(void);
void pl_filter(unsigned frequency);
void pl_af_select(unsigned mode);
void pl_speaker(unsigned on);
void pl_wake(void);
void pl_internal_spk(unsigned enabled);
void pl_kiss_tx(const void *data, unsigned length);
void pl_ptt_press(void);
void pl_ptt_release(unsigned arg);
int pl_ble_send(unsigned attr_handle, const void *data, unsigned length);
unsigned pl_ble_cccd(unsigned attr_handle);
void pl_lock(void);
void pl_unlock(void);
void pl_bt_int_mic(unsigned enabled);
int pl_part_read(unsigned partition, unsigned offset, void *dst, unsigned length);
#define pl_refresh()   ((void (*)(unsigned))0x01E58E3Eu)(0u)
#define pl_load_tx_pwr() ((void (*)(void))0x01E56B70u)()
#define pl_alloc       ((void *(*)(unsigned))0x01E31068u)
#define pl_free        ((void (*)(void *))0x01E31066u)
#define pl_dac_rate    ((void (*)(void *, unsigned))0x01E434C8u)
#define pl_dac_start   ((void (*)(void *))0x01E43534u)
#define pl_dac_write128 ((void (*)(const void *))0x01E43698u)
#define pl_audio_vol   ((void (*)(unsigned, unsigned))0x01E60EDAu)
#define pl_adc_add     ((void (*)(void *))0x01E45078u)
#define pl_adc_remove  ((void (*)(void *))0x01E44D5Eu)
#define pl_mic_open    ((void (*)(void *))0x01E44F54u)
#define pl_mic_gain    ((void (*)(void *, unsigned))0x01E44F3Au)
#define pl_mic_rate    ((void (*)(void *, unsigned))0x01E4505Eu)
#define pl_mic_bufs    ((void (*)(int16_t *, unsigned))0x01E45062u)
#define pl_mic_start   ((void (*)(void *))0x01E45202u)
#define pl_adc_disable ((void (*)(void))0x01E44D18u)

#define PL_TICK        (*(const volatile uint32_t *)0x1D8B0u)
#define PL_MOD         (*(volatile uint8_t *)(0x11AD0u + 37u))
#define PL_FREQ        (*(volatile uint32_t *)(0x11AD0u + 0x1BCu))
#define PL_BAND        (*(volatile uint8_t *)(0x11AD0u + 0x10CDu))
#define PL_RX_FREQ     (*(volatile uint32_t *)0x11C8Cu)
#define PL_OFFSET      (*(volatile uint32_t *)0x11C98u)
#define PL_TX_FREQ     (*(volatile uint32_t *)0x11C9Cu)
#define PL_RX_TONE     (*(volatile uint16_t *)0x11B68u)
#define PL_TX_TONE     (*(volatile uint16_t *)0x11B6Au)
#define PL_RX_TTYPE    (*(volatile uint8_t *)0x11AE7u)
#define PL_TX_TTYPE    (*(volatile uint8_t *)0x11AEEu)
#define PL_BW          (*(volatile uint8_t *)0x1224Au)
#define PL_TX_POWER    (*(volatile uint8_t *)0x1224Bu)
#define PL_SKIP_RELOAD (*(volatile uint8_t *)0x11AFDu)
#define PL_RF_ASLEEP   (*(const volatile uint8_t *)0x11B01u)
#define PL_SPK_STATE   (*(const volatile uint8_t *)0x11B4Du)
#define PL_SHIFT_MODE  (*(volatile uint8_t *)0x12259u)
#define PL_TALKAROUND  (*(volatile uint8_t *)0x12BBAu)
#define PL_BT_MIC      (*(const volatile uint8_t *)0xC1BBu)
#define PL_BT_EXT_MODE (*(const volatile uint8_t *)0xC1B0u)
#define PL_BT_SPK      (*(const volatile uint8_t *)(0xC0F0u + 204u))
#define PL_BLE_HANDLE  (*(const volatile uint16_t *)0x11B5Au)
#define PL_BATT_CV     (*(const volatile uint16_t *)0x11B80u)
#define PL_PROGRAMMING (*(const volatile uint32_t *)0x11E64u)
#define PL_TRIM_UHF    (*(const volatile int16_t *)0x12136u)
#define PL_TRIM_VHF    (*(const volatile int16_t *)0x12138u)
#define PL_GPIO_OUT    (*(volatile uint32_t *)0x1E5000u)
#define PL_GPIO_DIR    (*(volatile uint32_t *)0x1E5008u)

#define PL_ADC_DRV     ((volatile struct pl_adc_driver *)0x12358u)
#define PL_ADC_MMIO    0x1E2F40u
#define PL_ANALOG_MMIO 0x1E19C0u
#define PL_DAC_HANDLE  ((void *)0x134BCu)

#define PL_RING        ((const volatile uint8_t *)0x16634u)
#define PL_RING_WRITE  (*(const volatile uint16_t *)0x16E34u)
#define PL_RING_READ   (*(volatile uint16_t *)0x16E36u)
#define PL_RING_MASK   2047u

#define PL_CTL_MAGIC_PTR ((const volatile uint32_t *)0x29880u)
#define PL_CTL_LINK_PTR  ((struct pl_live_link *const volatile *)0x29888u)
#define PL_CTL_MAGIC   0x32454c42u

enum {
    KISS_NOTIFY_HANDLE = 0x19u,
    KISS_CCCD_HANDLE = 0x1Au,
    FEND = 0xC0u,
    FESC = 0xDBu,
    TFEND = 0xDCu,
    TFESC = 0xDDu,
    TX_ON = 0x4000u,
    TONE_NONE = 0xFFFFu,
    MIN_RX = 1800000u,
    MAX_RX = 60000000u,
    TX_WATCHDOG_TICKS = 2000u,   /* 20 s safety limit without live TX audio */
    TX_AUDIO_IDLE_TICKS = 1500u, /* 15 s cutoff if phone audio TX stream stops */
    SPEC_CHUNK_BINS = 40u,
    SPEC_MAX_BINS = 240u,
    RING_BUF_MAX = 140u,
    WIRE_MAX = 520u,
    AUD_RATE = 8000u,
    AUD_DMA_PTS = 128u,
    AUD_RING_PTS = 512u,
    AUD_FRAME_PTS = 160u,
    AUD_FRAME_BYTES = 84u
};

enum {
    MODE_IDLE = 0,
    MODE_VFO = 1,
    MODE_SPEC = 2,
    MODE_APRS = 3,
    MODE_CATCH = 4
};

enum {
    CMD_PING = 0x01u,
    CMD_TUNE = 0x02u,
    CMD_SPEC_START = 0x03u,
    CMD_SPEC_STOP = 0x04u,
    CMD_APRS_MODE = 0x05u,
    CMD_CATCH_START = 0x06u,
    CMD_SET_AUDIO = 0x07u,
    CMD_VOICE_PTT = 0x08u,
    CMD_AUDIO_CFG = 0x09u,
    CMD_AUDIO_TX = 0x0Au,
    CMD_RF_CFG = 0x0Bu,
    CMD_CH_READ = 0x0Cu,
    CMD_SET_REGION = 0x0Du,
    RSP_STATUS = 0x81u,
    RSP_SPEC_CHUNK = 0x83u,
    RSP_GPS_NMEA = 0x85u,
    RSP_CATCH_HIT = 0x86u,
    RSP_TX_ACK = 0x88u,
    RSP_AUDIO_RX = 0x89u,
    RSP_AUDIO_STAT = 0x8Au,
    RSP_CH_DATA = 0x8Cu
};

enum { XPORT_NONE = 0, XPORT_BLE = 2 };
enum { ADC_ERR_OK = 0, ADC_ERR_BT = 1, ADC_ERR_PIN = 2, ADC_ERR_UNINIT = 3, ADC_ERR_BUSY = 4, ADC_ERR_MEM = 5, ADC_ERR_DMA = 6 };

#define R32(addr) (*(volatile uint32_t *)(uintptr_t)(addr))

struct pl_adc_output {
    struct pl_adc_output *next, *prev;
    void *context;
    void (*receive)(void *, const int16_t *, int);
};

struct pl_adc_mic {
    uint8_t gain, buffer_count;
    uint16_t buffer_bytes, sample_rate;
    int16_t *buffers;
    void *driver;
};

struct pl_adc_driver {
    struct pl_adc_output *first, *last;
    const void *platform;
    int32_t references;
    uint8_t channels, input, state;
};

struct pl_adc_sess {
    struct pl_adc_output output;
    struct pl_adc_mic mic;
    uint32_t pin[4], adc_mmio[4], analog[6];
    uint8_t drv_state, drv_input;
    volatile uint16_t head, tail;
    volatile uint8_t overrun;
    int16_t dma[2u * AUD_DMA_PTS] __attribute__((aligned(4)));
    int16_t ring[AUD_RING_PTS];
};

static const uint16_t ima_step[89] = {
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
    34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
    157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658,
    724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024,
    3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
    15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
};

static const int8_t ima_idx_tbl[8] = { -1, -1, -1, -1, 2, 4, 6, 8 };

static const uint8_t analog_off[6] = { 0u, 12u, 32u, 40u, 44u, 48u };
static const uint32_t analog_mask[6] = {
    0x00000003u, 0x00010008u, 0x00031F00u, 0xFFFFC000u, 0x001FFFF0u, 0x0AF3CD57u
};

struct pl_live_link {
    struct h9_kiss_stream stream;
    struct h9_kiss_frame pending;
    uint32_t queued;
    uint16_t handle, generation;
    uint8_t notify_length, notify_offset, send_stalls;
    uint8_t chunk[20];
    uint8_t tx_wire[511];
};

struct saved_radio {
    uint32_t gpio_out, gpio_dir;
    uint8_t spk, bt_spk, bt_mic;
};

struct pl_state {
    /* Hot scalar/pointer fields kept in low offsets for compact pi32v2 loads/stores. */
    struct pl_adc_sess *adc;
    uint32_t cur_freq, tx_freq, rf_tx_freq, spec_start, spec_step, catch_prev_freq, catch_filter_tick;
    uint32_t status_tick, ui_tick, tx_tick, tx_aud_tick;
    uint32_t rx_pkts, tx_pkts, aprs_cnt;
    uint16_t rx_reg30, spec_total, spec_pos, cur_tone, rf_rx_tone, rf_rx_wire, rf_tx_tone;
    uint16_t ring_len, nmea_len, bk_mic_lvl, tx_head, tx_tail;
    uint8_t mode, cur_am, spk_on, tx_on, xport, spec_am, spec_uhf, ble_chunk;
    uint8_t rf_bw, rf_pwr, rf_rx_ttype, rf_tx_ttype, tx_region;
    uint8_t audio_en, audio_sq, audio_mask, rx_gain, tx_vol, dac_init, adc_err, peak_pct;
    uint8_t catch_band, catch_uhf, ring_esc, rssi_db, noise, dirty, ui_force, sq_open;
    uint8_t local_mode, menu_down, nav_down, rx_adpcm_idx, aud_seq;
    struct saved_radio saved;
    uint8_t aud_frame[AUD_FRAME_BYTES];
    uint8_t spec_hdr[12u + SPEC_CHUNK_BINS];
    uint8_t ring_buf[RING_BUF_MAX];
    char nmea_line[84];
    struct h9_kiss_frame rx_frame;
    uint8_t wire[WIRE_MAX];
    int16_t aud_pcm[AUD_FRAME_PTS];
    int16_t tx_ring[AUD_RING_PTS];
};

static uint32_t get_u32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static uint16_t get_u16(const uint8_t *p)
{
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

static void put_u32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24);
}

static void put_u16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8);
}

static int tx_band_allowed(uint8_t r2, uint32_t f)
{
    uint32_t max_2m = r2 ? 14800000u : 14600000u;
    return (f >= 14400000u && f <= max_2m) || (f >= 43000000u && f <= 44000000u);
}

static uint32_t clamp_rx(uint32_t f)
{
    if (f < MIN_RX) return MIN_RX;
    if (f > MAX_RX) return MAX_RX;
    return f;
}

static unsigned read_db(void)
{
    unsigned sum = 0u;
    for (unsigned i = 0u; i < 4u; ++i)
        sum += pl_read_reg(0x67u) & 0x1FFu;
    unsigned db = (sum >> 2) >> 1;
    return db > 255u ? 255u : db;
}

static uint16_t decode_ctcss(unsigned raw)
{
    if (raw & 0x8000u) return TONE_NONE;
    unsigned t = ((raw & 0x1FFFu) * 10000u) / 2064u;
    return (t >= 600u && t <= 2600u) ? (uint16_t)t : TONE_NONE;
}

static uint16_t decode_dcs(unsigned high, unsigned low)
{
    if (high & 0x8000u) return TONE_NONE;
    unsigned orig = ((high & 0x7FFu) << 12) | (low & 0xFFFu);
    if (!orig || orig == 0x7FFFFFu) return TONE_NONE;
    unsigned best = TONE_NONE;
    for (unsigned rev = 0u; rev < 2u; ++rev) {
        unsigned w = rev ? (orig ^ 0x7FFFFFu) : orig;
        for (unsigned rot = 0u; rot < 23u; ++rot) {
            if ((w & 0xE00u) == 0x800u) {
                unsigned p = w & 0xFFFu;
                for (unsigned i = 0u; i < 12u; ++i) {
                    p <<= 1;
                    if (p & 0x1000u) p ^= 0x8EAu;
                }
                if (((p >> 1) & 0x7FFu) == (w >> 12)) {
                    unsigned c = ((w & 0x1C0u) << 2) | ((w & 0x38u) << 1) | (w & 7u);
                    unsigned code = c | (rev ? 0xC000u : 0x8000u);
                    if (code < best) best = code;
                }
            }
            w = (w >> 1) | ((w & 1u) << 22);
        }
    }
    return (uint16_t)best;
}

static uint16_t decode_wire_tone(uint16_t raw, uint8_t *ttype)
{
    if (!raw || raw == TONE_NONE) { *ttype = 0u; return 0u; }
    if (raw & 0x8000u) {
        *ttype = (raw & 0x4000u) ? 3u : 2u;
        return (uint16_t)((((raw >> 8) & 7u) << 6) | (((raw >> 4) & 7u) << 3) | (raw & 7u));
    }
    unsigned n3 = (raw >> 12) & 0xFu, n2 = (raw >> 8) & 0xFu, n1 = (raw >> 4) & 0xFu, n0 = raw & 0xFu;
    if (n3 > 9u || n2 > 9u || n1 > 9u || n0 > 9u) { *ttype = 0u; return 0u; }
    unsigned tenths = n3 * 1000u + n2 * 100u + n1 * 10u + n0;
    if (tenths < 600u || tenths > 2600u) { *ttype = 0u; return 0u; }
    *ttype = 1u;
    return (uint16_t)tenths;
}

static uint16_t observed_tone(void)
{
    (void)pl_read_reg(0x0Cu);
    unsigned h = pl_read_reg(0x69u);
    uint16_t t = decode_dcs(h, pl_read_reg(0x6Au));
    return (t != TONE_NONE) ? t : decode_ctcss(pl_read_reg(0x68u));
}

static void spec_wait(void)
{
    for (volatile unsigned i = 0u; i < 16000u; ++i) { }
}

static unsigned active_xport(void)
{
    if (*PL_CTL_MAGIC_PTR == PL_CTL_MAGIC &&
        PL_BLE_HANDLE && (pl_ble_cccd(KISS_CCCD_HANDLE) & 1u)) {
        return XPORT_BLE;
    }
    return XPORT_NONE;
}

static unsigned encode_kiss_prefixed(uint8_t *out, unsigned cap, uint8_t cmd,
                                     const uint8_t *prefix, unsigned plen,
                                     const uint8_t *data, unsigned len)
{
    if (cap < 3u) return 0u;
    unsigned w = 0u;
    out[w++] = FEND;
    out[w++] = cmd;
    for (unsigned s = 0u; s < 2u; ++s) {
        const uint8_t *src = s ? data : prefix;
        unsigned slen = s ? len : plen;
        for (unsigned i = 0u; i < slen; ++i) {
            uint8_t b = src[i];
            unsigned need = (b == FEND || b == FESC) ? 2u : 1u;
            if (w + need + 1u > cap) return 0u;
            if (b == FEND) { out[w++] = FESC; out[w++] = TFEND; }
            else if (b == FESC) { out[w++] = FESC; out[w++] = TFESC; }
            else out[w++] = b;
        }
    }
    out[w++] = FEND;
    return w;
}

static void tx_kiss_wire(struct pl_state *st, unsigned w);

static void tx_kiss_wire(struct pl_state *st, unsigned w)
{
    if (!w || st->xport == XPORT_NONE) return;
    unsigned off = 0u;
    unsigned step = st->ble_chunk;
    while (off < w && PL_BLE_HANDLE && (pl_ble_cccd(KISS_CCCD_HANDLE) & 1u)) {
        unsigned chunk = w - off;
        if (chunk > step) chunk = step;
        unsigned retries = 0u;
        while (pl_ble_send(KISS_NOTIFY_HANDLE, st->wire + off, chunk) != 0 && retries < 12u) {
            h9_delay(1u);
            ++retries;
        }
        if (retries >= 12u) return;
        off += chunk;
    }
    ++st->tx_pkts;
    st->dirty = 1u;
}

static void adc_rx_cb(void *ctx, const int16_t *samples, int bytes)
{
    struct pl_adc_sess *a = ctx;
    if (!a || bytes <= 0 || (bytes & 1)) return;
    unsigned cnt = (unsigned)bytes >> 1;
    unsigned head = a->head;
    unsigned slots = (a->tail - head - 1u) & (AUD_RING_PTS - 1u);
    if (cnt > slots) {
        a->overrun = 1u;
        return;
    }
    for (unsigned i = 0u; i < cnt; ++i) {
        a->ring[head] = samples[i];
        head = (head + 1u) & (AUD_RING_PTS - 1u);
    }
    __asm__ volatile ("" ::: "memory");
    a->head = (uint16_t)head;
}

__attribute__((noinline))
static void audio_rx_stop(struct pl_state *st)
{
    struct pl_adc_sess *a = st->adc;
    if (!a) return;
    pl_adc_remove(&a->output);
    pl_adc_disable();
    PL_ADC_DRV->channels = 0u;
    PL_ADC_DRV->state = a->drv_state;
    PL_ADC_DRV->input = a->drv_input;
    for (unsigned i = 0u; i < 4u; ++i) {
        unsigned addr = 0x1E5088u + i * 4u;
        R32(addr) = (R32(addr) & ~64u) | a->pin[i];
    }
    R32(PL_ADC_MMIO) = (R32(PL_ADC_MMIO) & ~0xFF0F0F0Fu) | a->adc_mmio[0];
    for (unsigned i = 1u; i < 4u; ++i) R32(PL_ADC_MMIO + i * 4u) = a->adc_mmio[i];
    for (unsigned i = 0u; i < sizeof analog_off; ++i) {
        unsigned addr = PL_ANALOG_MMIO + analog_off[i];
        uint32_t mask = analog_mask[i];
        R32(addr) = (R32(addr) & ~mask) | (a->analog[i] & mask);
    }
    st->adc = 0;
    pl_free(a);
}

__attribute__((noinline))
static void audio_rx_start(struct pl_state *st)
{
    if (st->adc) return;
    unsigned err = 0u;
    if (!(R32(0x1E5088u) & 64u)) err = ADC_ERR_PIN;
    else if (!PL_ADC_DRV->platform || !PL_ADC_DRV->first || !PL_ADC_DRV->last) err = ADC_ERR_UNINIT;
    else if ((R32(PL_ADC_MMIO) & 0x30u) || PL_ADC_DRV->first != (const void *)PL_ADC_DRV ||
             PL_ADC_DRV->last != (const void *)PL_ADC_DRV ||
             PL_ADC_DRV->channels || ((const uint8_t *)PL_ADC_DRV->platform)[2])
        err = ADC_ERR_BUSY;
    if (err) {
        st->adc_err = (uint8_t)err;
        return;
    }
    struct pl_adc_sess *a = pl_alloc(sizeof *a);
    if (!a) { st->adc_err = ADC_ERR_MEM; return; }
    memset(a, 0, sizeof *a);
    a->output.context = a;
    a->output.receive = adc_rx_cb;
    for (unsigned i = 0u; i < 4u; ++i) a->pin[i] = R32(0x1E5088u + i * 4u) & 64u;
    a->adc_mmio[0] = R32(PL_ADC_MMIO) & 0xFF0F0F0Fu;
    for (unsigned i = 1u; i < 4u; ++i) a->adc_mmio[i] = R32(PL_ADC_MMIO + i * 4u);
    a->drv_state = PL_ADC_DRV->state;
    a->drv_input = PL_ADC_DRV->input;
    for (unsigned i = 0u; i < sizeof analog_off; ++i) {
        a->analog[i] = R32(PL_ANALOG_MMIO + analog_off[i]);
    }
    pl_mic_open(&a->mic);
    pl_mic_rate(&a->mic, AUD_RATE);
    pl_mic_gain(&a->mic, st->rx_gain);
    pl_mic_bufs(a->dma, 2u * AUD_DMA_PTS);
    pl_adc_add(&a->output);
    pl_mic_start(&a->mic);
    st->adc = a;
    if ((R32(PL_ADC_MMIO) & 0x30u) != 0x30u) {
        audio_rx_stop(st);
        st->adc_err = ADC_ERR_DMA;
        return;
    }
    st->adc_err = ADC_ERR_OK;
}

static int ima_apply(int *predp, uint8_t *idxp, int code)
{
    int idx = *idxp;
    int step = ima_step[idx];
    int d = (step >> 3) + ((code & 4) ? step : 0) + ((code & 2) ? (step >> 1) : 0) + ((code & 1) ? (step >> 2) : 0);
    int pred = *predp + ((code & 8) ? -d : d);
    if (pred > 32767) pred = 32767; else if (pred < -32768) pred = -32768;
    idx += ima_idx_tbl[code & 7];
    if (idx < 0) idx = 0; else if (idx > 88) idx = 88;
    *predp = pred;
    *idxp = (uint8_t)idx;
    return pred;
}

__attribute__((noinline))
static void ima_encode_frame(struct pl_state *st, const int16_t *pcm, unsigned count)
{
    int pred = pcm[0];
    uint8_t idx = st->rx_adpcm_idx <= 88u ? st->rx_adpcm_idx : 0u;
    st->aud_frame[0] = st->aud_seq++;
    st->aud_frame[1] = idx;
    put_u16(st->aud_frame + 2u, (uint16_t)(int16_t)pred);
    unsigned byte_i = 4u;
    uint8_t packed = 0u;
    for (unsigned i = 0u; i < count; ++i) {
        int step = ima_step[idx];
        int diff = (int)pcm[i] - pred;
        int code = 0;
        if (diff < 0) { code = 8; diff = -diff; }
        if (diff >= step) { code |= 4; diff -= step; }
        if (diff >= (step >> 1)) { code |= 2; diff -= (step >> 1); }
        if (diff >= (step >> 2)) code |= 1;
        ima_apply(&pred, &idx, code);
        if ((i & 1u) == 0u) packed = (uint8_t)code;
        else st->aud_frame[byte_i++] = (uint8_t)(packed | (code << 4));
    }
    st->rx_adpcm_idx = idx;
}

__attribute__((noinline))
static void ima_decode_to_tx(struct pl_state *st, const uint8_t *frame, unsigned flen)
{
    if (flen <= 4u) return;
    uint8_t idx = frame[1] <= 88u ? frame[1] : 0u;
    int pred = (int16_t)get_u16(frame + 2u);
    unsigned head = st->tx_head;
    for (unsigned i = 4u; i < flen; ++i) {
        uint8_t b = frame[i];
        for (unsigned n = 0u; n < 2u; ++n) {
            int sample = ima_apply(&pred, &idx, n ? (b >> 4) : (b & 0x0Fu));
            unsigned next = (head + 1u) & (AUD_RING_PTS - 1u);
            if (next != st->tx_tail) {
                st->tx_ring[head] = (int16_t)sample;
                head = next;
            }
        }
    }
    st->tx_head = (uint16_t)head;
}

static void send_hl(struct pl_state *st, uint8_t op, const uint8_t *body, unsigned blen);
static void apply_audio_cfg(struct pl_state *st, uint8_t en, uint8_t spk);

static unsigned rx_gate_open(struct pl_state *st)
{
    if (st->audio_sq && st->rssi_db < st->audio_sq) return 0u;
    if (!st->rf_rx_ttype) return 1u;
    if (st->cur_am) return 0u;
    uint16_t t = observed_tone();
    if (t == TONE_NONE) return 0u;
    if (st->rf_rx_ttype == 1u) {
        if (t & 0x8000u) return 0u;
        unsigned d = t > st->rf_rx_tone ? t - st->rf_rx_tone : st->rf_rx_tone - t;
        return d <= 8u;
    }
    if (!(t & 0x8000u)) return 0u;
    return t == st->rf_rx_wire;
}

__attribute__((noinline))
static void audio_rx_pump(struct pl_state *st)
{
    struct pl_adc_sess *a = st->adc;
    if (!a || st->tx_on || !st->audio_en || st->mode != MODE_VFO) return;
    if (a->overrun) {
        pl_lock();
        a->tail = a->head;
        a->overrun = 0u;
        pl_unlock();
        return;
    }
    for (unsigned n = 0u; n < 2u; ++n) {
        unsigned avail = (a->head - a->tail) & (AUD_RING_PTS - 1u);
        if (avail < AUD_FRAME_PTS) break;
        unsigned tail = a->tail;
        int peak = 0;
        for (unsigned i = 0u; i < AUD_FRAME_PTS; ++i) {
            int16_t v = a->ring[tail];
            st->aud_pcm[i] = v;
            int av = v < 0 ? -v : v;
            if (av > peak) peak = av;
            tail = (tail + 1u) & (AUD_RING_PTS - 1u);
        }
        __asm__ volatile ("" ::: "memory");
        a->tail = (uint16_t)tail;
        unsigned pct = (unsigned)((peak * 100) >> 15);
        st->peak_pct = pct > 100u ? 100u : (uint8_t)pct;
        st->dirty = 1u;
        st->rssi_db = (uint8_t)read_db();
        st->sq_open = (uint8_t)rx_gate_open(st);
        if (st->xport == XPORT_BLE && st->sq_open) {
            ima_encode_frame(st, st->aud_pcm, AUD_FRAME_PTS);
            send_hl(st, RSP_AUDIO_RX, st->aud_frame, AUD_FRAME_BYTES);
        }
    }
}

__attribute__((noinline))
static void audio_tx_pump(struct pl_state *st)
{
    if (!st->tx_on || !st->audio_en || !st->dac_init) return;
    for (unsigned n = 0u; n < 2u; ++n) {
        unsigned avail = (st->tx_head - st->tx_tail) & (AUD_RING_PTS - 1u);
        if (avail < 64u) break;
        unsigned tail = st->tx_tail;
        int16_t blk[64];
        for (unsigned i = 0u; i < 64u; ++i) {
            blk[i] = st->tx_ring[tail];
            tail = (tail + 1u) & (AUD_RING_PTS - 1u);
        }
        st->tx_tail = (uint16_t)tail;
        pl_dac_write128(blk);
    }
}

static void send_audio_stat(struct pl_state *st)
{
    uint8_t sq = (st->audio_en && !st->tx_on && st->sq_open) ? 8u : 0u;
    uint16_t fill = (uint16_t)((st->tx_head - st->tx_tail) & (AUD_RING_PTS - 1u));
    uint8_t tx_pct = (uint8_t)((fill * 100u) / AUD_RING_PTS);
    uint8_t p[7] = {
        (uint8_t)((st->audio_en ? 1u : 0u) | (st->adc ? 2u : 0u) | ((st->tx_on && st->dac_init) ? 4u : 0u) | sq),
        st->adc_err,
        st->audio_mask,
        st->peak_pct,
        (uint8_t)st->bk_mic_lvl,
        (uint8_t)(st->bk_mic_lvl >> 8),
        tx_pct
    };
    send_hl(st, RSP_AUDIO_STAT, p, 7u);
}

static void send_kiss_frame(struct pl_state *st, uint8_t cmd, const uint8_t *data, unsigned len)
{
    if (len <= H9_KISS_MAX_AX25)
        tx_kiss_wire(st, encode_kiss_prefixed(st->wire, sizeof st->wire, cmd, 0, 0u, data, len));
}

static void send_hl(struct pl_state *st, uint8_t op, const uint8_t *body, unsigned blen)
{
    if (blen + 3u > H9_KISS_MAX_HARDWARE) return;
    uint8_t hdr[3] = { 'H', 'L', op };
    tx_kiss_wire(st, encode_kiss_prefixed(st->wire, sizeof st->wire, H9_KISS_SET_HARDWARE, hdr, 3u, body, blen));
}

__attribute__((noinline))
static void send_status(struct pl_state *st)
{
    uint8_t p[16];
    p[0] = 1u;
    p[1] = st->mode;
    put_u32(p + 2, st->cur_freq);
    p[6] = st->cur_am;
    p[7] = st->spk_on;
    p[8] = st->rssi_db;
    p[9] = st->noise;
    put_u16(p + 10, st->cur_tone);
    p[12] = st->tx_on;
    p[13] = st->xport;
    put_u16(p + 14, PL_BATT_CV);
    send_hl(st, RSP_STATUS, p, sizeof p);
}

static void send_tx_ack(struct pl_state *st, uint8_t ok, uint8_t code)
{
    uint8_t p[2] = { ok, code };
    send_hl(st, RSP_TX_ACK, p, 2u);
}

static void set_audio_hw(struct pl_state *st, unsigned on)
{
    uint8_t en = on ? 1u : 0u;
    if (st->mode == MODE_APRS) {
        pl_write_reg(0x30u, 0xBFF5u);
        pl_speaker(en);
        return;
    }
    unsigned af_en = st->audio_en ? (!st->tx_on && st->mode == MODE_VFO) : en;
    unsigned spk_en = !st->audio_en && en;
    if (af_en) pl_write_reg(0x47u, st->cur_am ? 0x6740u : 0x6140u);
    pl_write_reg(0x30u, af_en ? (unsigned)(st->rx_reg30 | 0x0200u) : st->rx_reg30);
    if (spk_en) {
        PL_GPIO_DIR &= ~8u;
        PL_GPIO_OUT |= 8u;
        pl_speaker(1u);
        pl_internal_spk(1u);
    } else {
        PL_GPIO_OUT &= ~8u;
        pl_speaker(0u);
        pl_internal_spk(0u);
    }
}

__attribute__((noinline))
static void set_audio(struct pl_state *st, unsigned on)
{
    st->spk_on = on ? 1u : 0u;
    set_audio_hw(st, st->spk_on);
}

__attribute__((noinline))
static void apply_rf_regs(const struct pl_state *st, uint32_t rx_f, uint32_t tx_f, unsigned am)
{
    if (PL_RF_ASLEEP) pl_wake();
    PL_MOD = am ? 1u : 0u;
    PL_FREQ = rx_f;
    PL_RX_FREQ = rx_f;
    PL_TX_FREQ = tx_f;
    PL_BAND = (uint8_t)((tx_f ? tx_f : rx_f) > 29999999u);
    PL_BW = st->rf_bw;
    PL_TX_POWER = st->rf_pwr;
    PL_RX_TONE = st->rf_rx_tone;
    PL_RX_TTYPE = st->rf_rx_ttype;
    PL_TX_TONE = st->rf_tx_tone;
    PL_TX_TTYPE = st->rf_tx_ttype;
}

static void tune_rf(struct pl_state *st, uint32_t rx_f, uint32_t tx_f, unsigned am)
{
    apply_rf_regs(st, rx_f, tx_f, am);
    pl_retune();
    pl_filter(rx_f);
    if (!st->rf_rx_ttype) pl_write_reg(0x51u, 0x0300u);
    st->rx_reg30 = (uint16_t)(pl_read_reg(0x30u) & ~0x0200u);
}

__attribute__((noinline))
static void tune_vfo(struct pl_state *st, uint32_t freq, unsigned am, unsigned spk)
{
    freq = clamp_rx(freq);
    st->cur_freq = freq;
    st->cur_am = am ? 1u : 0u;
    tune_rf(st, freq, st->rf_tx_freq ? st->rf_tx_freq : freq, st->cur_am);
    set_audio(st, spk);
}

__attribute__((noinline))
static void resume_vfo(struct pl_state *st)
{
    st->mode = MODE_VFO;
    tune_vfo(st, st->cur_freq, st->cur_am, st->spk_on);
    if (st->audio_en) audio_rx_start(st);
}

static void enter_spec_band(struct pl_state *st, uint32_t freq)
{
    tune_rf(st, freq, freq, st->spec_am);
    st->spec_uhf = (uint8_t)(freq > 29999999u);
}

static void tune_aprs(struct pl_state *st, uint32_t freq, unsigned spk)
{
    tune_vfo(st, freq, 0u, 0u);
    pl_af_select(1u);
    pl_write_reg(0x30u, 0xBFF5u);
    st->rx_reg30 = 0xBFF5u;
    set_audio(st, spk);
}

static void tune_spec_raw(struct pl_state *st, uint32_t freq)
{
    int16_t trim = (freq > 29999999u) ? PL_TRIM_UHF : PL_TRIM_VHF;
    int32_t adj = (int32_t)freq + (int32_t)(trim / 10);
    if (adj < (int32_t)MIN_RX) adj = MIN_RX;
    if (adj > (int32_t)MAX_RX) adj = MAX_RX;
    uint32_t f = (uint32_t)adj;
    pl_write_reg(0x38u, (unsigned)(f & 0xFFFFu));
    pl_write_reg(0x39u, (unsigned)((f >> 16) & 0xFFFFu));
    pl_write_reg(0x30u, 0u);
    pl_write_reg(0x30u, st->rx_reg30);
    spec_wait();
}

__attribute__((noinline))
static void stop_ptt_if_active(struct pl_state *st)
{
    if (!st->tx_on) return;
    pl_ptt_release(0u);
    st->tx_on = 0u;
    st->dac_init = 0u;
    st->bk_mic_lvl = 0u;
    st->tx_head = st->tx_tail = 0u;
    pl_bt_int_mic(st->saved.bt_mic);
    h9_led(0u);
    if (st->mode == MODE_VFO) resume_vfo(st);
    else tune_vfo(st, st->cur_freq, st->cur_am, st->spk_on);
    send_tx_ack(st, 1u, 3u);
    st->dirty = 1u;
}

static void set_tx_vol(uint8_t vol)
{
    for (unsigned s = 0u; s <= 4u; ++s) pl_audio_vol(s, vol);
}

static void start_catch(struct pl_state *st, unsigned band)
{
    stop_ptt_if_active(st);
    set_audio_hw(st, 0u);
    st->mode = MODE_CATCH;
    st->catch_band = (uint8_t)(band <= 2u ? band : 0u);
    st->catch_uhf = (st->catch_band == 2u) ? 1u : 0u;
    st->catch_prev_freq = 0u;
    st->catch_filter_tick = PL_TICK;
    pl_write_reg(0x70u, 0u);
    pl_write_reg(0x58u, 0u);
    pl_filter(st->catch_uhf ? 43500000u : 14500000u);
    pl_write_reg(0x32u, 0x0245u);
    st->dirty = 1u;
}

static void capture_radio(struct saved_radio *s)
{
    s->spk = PL_SPK_STATE & 1u;
    s->bt_spk = PL_BT_SPK;
    s->bt_mic = PL_BT_MIC ? 1u : 0u;
    s->gpio_out = PL_GPIO_OUT & 8u;
    s->gpio_dir = PL_GPIO_DIR & 8u;
}

__attribute__((noinline))
static void restore_radio(const struct saved_radio *s)
{
    pl_bt_int_mic(s->bt_mic);
    pl_speaker(0u);
    pl_write_reg(0x32u, 0x0244u);
    pl_write_reg(0x30u, 0xBDF5u);
    while (pl_read_reg(0x30u) & TX_ON) h9_delay(10u);
    pl_refresh();
    pl_retune();
    pl_internal_spk(s->bt_spk);
    pl_speaker(s->spk);
    PL_GPIO_OUT = (PL_GPIO_OUT & ~8u) | s->gpio_out;
    PL_GPIO_DIR = (PL_GPIO_DIR & ~8u) | s->gpio_dir;
}

__attribute__((noinline))
static void poll_hub_ring(struct pl_state *st)
{
    unsigned w = PL_RING_WRITE & PL_RING_MASK;
    unsigned r = PL_RING_READ & PL_RING_MASK;
    while (r != w) {
        uint8_t b = PL_RING[r];
        r = (r + 1u) & PL_RING_MASK;
        if (b == FEND) {
            if (st->ring_len > 1u) {
                uint8_t cmd = st->ring_buf[0];
                if (cmd == 0x00u && st->ring_len - 1u >= H9_KISS_MIN_AX25) {
                    send_kiss_frame(st, H9_KISS_DATA, st->ring_buf + 1u, st->ring_len - 1u);
                    ++st->aprs_cnt;
                } else if (cmd == 0x10u) {
                    for (unsigned i = 1u; i < st->ring_len; ++i) {
                        char c = (char)st->ring_buf[i];
                        if (c == '$') st->nmea_len = 0u;
                        if (c == '\r' || c == '\n') {
                            if (st->nmea_len >= 12u) {
                                send_hl(st, RSP_GPS_NMEA, (const uint8_t *)st->nmea_line, st->nmea_len);
                            }
                            st->nmea_len = 0u;
                        } else if (st->nmea_len < sizeof st->nmea_line - 1u) {
                            st->nmea_line[st->nmea_len++] = c;
                        }
                    }
                }
            }
            st->ring_len = 0u;
            st->ring_esc = 0u;
        } else if (st->ring_esc) {
            b = (b == TFEND) ? FEND : (b == TFESC) ? FESC : b;
            st->ring_esc = 0u;
            if (st->ring_len < RING_BUF_MAX) st->ring_buf[st->ring_len++] = b;
        } else if (b == FESC) {
            st->ring_esc = 1u;
        } else {
            if (st->ring_len < RING_BUF_MAX) st->ring_buf[st->ring_len++] = b;
        }
    }
    PL_RING_READ = (uint16_t)r;
}

static int pop_kiss_in(struct pl_state *st)
{
    if (*PL_CTL_MAGIC_PTR != PL_CTL_MAGIC) return 0;
    int got = 0;
    pl_lock();
    struct pl_live_link *link = *PL_CTL_LINK_PTR;
    if (link && link->stream.incoming.count > 0u) {
        struct h9_kiss_queue *q = &link->stream.incoming;
        st->rx_frame = q->slot[q->head];
        q->head = (uint8_t)((q->head + 1u) % H9_KISS_SLOTS);
        --q->count;
        got = 1;
    }
    pl_unlock();
    if (got) {
        ++st->rx_pkts;
        st->dirty = 1u;
    }
    return got;
}

__attribute__((noinline))
static void handle_command(struct pl_state *st)
{
    const struct h9_kiss_frame *f = &st->rx_frame;
    if (f->command == H9_KISS_DATA) {
        stop_ptt_if_active(st);
        if (st->mode == MODE_CATCH) pl_write_reg(0x32u, 0x0244u);
        if (f->length < H9_KISS_MIN_AX25 || !tx_band_allowed(st->tx_region, st->cur_freq)) {
            send_tx_ack(st, 0u, 1u);
            return;
        }
        unsigned cap = H9_KISS_MODEM_BURST < sizeof st->wire ? H9_KISS_MODEM_BURST : sizeof st->wire;
        unsigned klen = encode_kiss_prefixed(st->wire, cap, 0x00u, 0, 0u, f->payload, f->length);
        if (!klen) {
            send_tx_ack(st, 0u, 4u);
            return;
        }
        uint8_t p_skip = PL_SKIP_RELOAD, p_shift = PL_SHIFT_MODE, p_talk = PL_TALKAROUND;
        uint32_t ftx = st->cur_freq;
        set_audio_hw(st, 0u);
        PL_SKIP_RELOAD = 1u;
        PL_SHIFT_MODE = 0u;
        PL_TALKAROUND = 0u;
        PL_MOD = 0u;
        PL_BAND = (uint8_t)(ftx > 29999999u);
        PL_RX_FREQ = ftx;
        PL_TX_FREQ = ftx;
        h9_led(1u);
        pl_kiss_tx(st->wire, klen);
        h9_led(0u);
        PL_SKIP_RELOAD = p_skip;
        PL_SHIFT_MODE = p_shift;
        PL_TALKAROUND = p_talk;
        if (st->mode == MODE_APRS) tune_aprs(st, ftx, st->spk_on);
        else tune_vfo(st, ftx, st->cur_am, st->spk_on);
        send_tx_ack(st, 1u, 0u);
        return;
    }

    if (f->command != H9_KISS_SET_HARDWARE || f->length < 3u ||
        f->payload[0] != 'H' || f->payload[1] != 'L')
        return;

    uint8_t op = f->payload[2];
    const uint8_t *b = f->payload + 3u;
    unsigned blen = f->length - 3u;
    if (st->mode == MODE_CATCH && op >= CMD_TUNE && op <= CMD_VOICE_PTT && op != CMD_CATCH_START) {
        pl_write_reg(0x32u, 0x0244u);
    }

    uint8_t rep = 0u;
    switch (op) {
    case CMD_PING:
        rep = 1u;
        break;
    case CMD_TUNE:
        if (blen < 6u) break;
        stop_ptt_if_active(st);
        st->cur_freq = clamp_rx(get_u32(b));
        st->cur_am = b[4] ? 1u : 0u;
        st->spk_on = b[5] ? 1u : 0u;
        resume_vfo(st);
        rep = 1u;
        break;
    case CMD_SPEC_START: {
        if (blen < 11u) break;
        stop_ptt_if_active(st);
        audio_rx_stop(st);
        set_audio_hw(st, 0u);
        st->spec_start = clamp_rx(get_u32(b));
        st->spec_step = get_u32(b + 4u);
        if (st->spec_step < 100u) st->spec_step = 100u;
        uint16_t bins = get_u16(b + 8u);
        if (bins < 10u) bins = 10u;
        if (bins > SPEC_MAX_BINS) bins = SPEC_MAX_BINS;
        st->spec_total = bins;
        st->spec_am = b[10] ? 1u : 0u;
        st->spec_pos = 0u;
        st->mode = MODE_SPEC;
        enter_spec_band(st, st->spec_start);
        st->dirty = 1u;
        break;
    }
    case CMD_SPEC_STOP:
        if (st->mode == MODE_SPEC || st->mode == MODE_CATCH) {
            resume_vfo(st);
            rep = 1u;
        }
        break;
    case CMD_APRS_MODE:
        if (blen < 5u) break;
        stop_ptt_if_active(st);
        audio_rx_stop(st);
        st->mode = MODE_APRS;
        tune_aprs(st, get_u32(b), b[4]);
        rep = 1u;
        break;
    case CMD_CATCH_START:
        if (blen < 1u) break;
        audio_rx_stop(st);
        start_catch(st, b[0]);
        rep = 1u;
        break;
    case CMD_SET_AUDIO:
        if (blen < 1u) break;
        set_audio(st, b[0]);
        rep = 1u;
        break;
    case CMD_AUDIO_CFG: {
        if (blen < 6u) break;
        uint8_t en = b[0] ? 1u : 0u;
        st->audio_sq = b[1];
        st->audio_mask = b[2];
        st->rx_gain = b[3] <= 15u ? b[3] : 8u;
        st->tx_vol = b[4] <= 30u ? b[4] : 24u;
        if (b[5] >= 20u && b[5] <= 180u) st->ble_chunk = b[5];
        if (st->tx_on && !en) stop_ptt_if_active(st);
        if (!st->tx_on) {
            st->dac_init = 0u;
            apply_audio_cfg(st, en, st->spk_on);
        } else if (st->dac_init) {
            set_tx_vol(st->tx_vol);
        }
        send_status(st);
        send_audio_stat(st);
        break;
    }
    case CMD_AUDIO_TX:
        if (blen > 4u && st->tx_on && st->audio_en) {
            st->tx_aud_tick = PL_TICK;
            ima_decode_to_tx(st, b, blen);
        }
        break;
    case CMD_RF_CFG: {
        if (blen < 10u) break;
        st->rf_tx_freq = get_u32(b);
        uint16_t rw = get_u16(b + 4u);
        st->rf_rx_wire = rw;
        st->rf_rx_tone = decode_wire_tone(rw, &st->rf_rx_ttype);
        st->rf_tx_tone = decode_wire_tone(get_u16(b + 6u), &st->rf_tx_ttype);
        st->rf_bw = b[8] ? 1u : 0u;
        st->rf_pwr = b[9] <= 2u ? b[9] : 0u;
        if (st->mode == MODE_VFO && !st->tx_on) {
            tune_vfo(st, st->cur_freq, st->cur_am, st->spk_on);
        }
        rep = 1u;
        break;
    }
    case CMD_CH_READ: {
        if (blen < 2u) break;
        unsigned start_ch = b[0] >= 1u && b[0] <= 199u ? b[0] : 1u;
        unsigned cnt = b[1] >= 1u && b[1] <= 8u ? b[1] : 8u;
        uint8_t bmp[25];
        if (!pl_part_read(4u, 0x1900u, bmp, 25u)) {
            for (unsigned i = 0u; i < cnt && start_ch + i <= 199u; ++i) {
                unsigned ch = start_ch + i;
                if (bmp[(ch - 1u) >> 3] & (1u << ((ch - 1u) & 7u))) {
                    uint8_t rec[25];
                    rec[0] = (uint8_t)ch;
                    if (!pl_part_read(4u, ch * 16u, rec + 1u, 16u) &&
                        !pl_part_read(4u, 0x0D40u + (ch - 1u) * 8u, rec + 17u, 8u)) {
                        send_hl(st, RSP_CH_DATA, rec, 25u);
                    }
                }
            }
        }
        break;
    }
    case CMD_SET_REGION:
        if (blen >= 1u) st->tx_region = b[0] ? 1u : 0u;
        break;
    case CMD_VOICE_PTT: {
        if (blen < 5u) break;
        uint8_t on = b[0];
        uint32_t f10 = get_u32(b + 1u);
        if (!f10) f10 = st->rf_tx_freq ? st->rf_tx_freq : st->cur_freq;
        if (on) {
            if (!tx_band_allowed(st->tx_region, f10)) {
                send_tx_ack(st, 0u, 1u);
                return;
            }
            if (!st->tx_on) {
                uint8_t want_spk = st->spk_on;
                audio_rx_stop(st);
                st->mode = MODE_VFO;
                tune_vfo(st, st->cur_freq, st->cur_am, 0u);
                st->spk_on = want_spk;
                apply_rf_regs(st, st->cur_freq, f10, 0u);
                PL_SHIFT_MODE = 0u;
                PL_OFFSET = 0u;
                PL_TALKAROUND = 0u;
                pl_load_tx_pwr();
                uint8_t p_skip = PL_SKIP_RELOAD;
                PL_SKIP_RELOAD = 1u;
                pl_ptt_press();
                PL_SKIP_RELOAD = p_skip;
                if (st->audio_en) {
                    set_tx_vol(st->tx_vol);
                    pl_dac_rate(PL_DAC_HANDLE, AUD_RATE);
                    pl_dac_start(PL_DAC_HANDLE);
                    st->dac_init = 1u;
                    st->tx_head = st->tx_tail = 0u;
                    pl_bt_int_mic(0u);
                    PL_GPIO_OUT &= ~8u;
                    pl_speaker(0u);
                }
                st->tx_freq = f10;
                st->bk_mic_lvl = 0u;
                st->tx_on = 1u;
                st->tx_tick = PL_TICK;
                st->tx_aud_tick = PL_TICK;
                h9_led(1u);
            }
            send_tx_ack(st, 1u, 2u);
        } else {
            stop_ptt_if_active(st);
        }
        st->dirty = 1u;
        break;
    }
    default:
        break;
    }
    if (rep) send_status(st);
}

static char *p_num(char *o, unsigned v, unsigned w)
{
    char rev[10];
    unsigned n = 0u;
    do { rev[n++] = (char)('0' + (v % 10u)); v /= 10u; } while (v);
    while (n < w) rev[n++] = '0';
    while (n) *o++ = rev[--n];
    return o;
}

__attribute__((noinline))
static void flush_row(char *buf, unsigned y, uint16_t fg)
{
    gfx_text(UI_LEFT, y, buf, 24u, 1u, fg, UI_BG);
    memset(buf, ' ', 24u);
}

__attribute__((noinline))
static char *p_kv(char *o, char k, unsigned v)
{
    *o++ = ' ';
    *o++ = k;
    *o++ = ':';
    return p_num(o, v, 1u);
}

static void draw_chrome(void)
{
    gfx_fill(0u, 0u, H9_WIDTH, H9_HEIGHT, UI_BG);
    ui_title("PHONE LINK");
    ui_footer("MENU:AUD UP/DN BACK:EXIT");
}

static void apply_audio_cfg(struct pl_state *st, uint8_t en, uint8_t spk)
{
    audio_rx_stop(st);
    st->peak_pct = 0u;
    st->audio_en = en;
    set_audio(st, en ? 0u : spk);
    if (en && !st->tx_on && st->mode == MODE_VFO) audio_rx_start(st);
}

static void draw_ui(const struct pl_state *st)
{
    char buf[26], *p;

    gfx_text(108u, UI_TITLE_Y, st->xport ? "BLE OK  " : "WAIT BLE", 8u, 1u,
             st->xport ? UI_OK : UI_ACCENT, UI_BG);

    uint32_t disp_f = st->tx_on ? st->tx_freq : st->cur_freq;
    p = p_num(buf, (unsigned)(disp_f / 100000u), 3u);
    *p++ = '.';
    *p_num(p, (unsigned)(disp_f % 100000u), 5u) = 0;
    gfx_text(UI_LEFT, 22u, buf, 9u, 2u, st->tx_on ? UI_DANGER : UI_TEXT, UI_BG);

    const char *m = st->tx_on ? "TX " : &"IDLVFOSPCAPRCTH"[(st->mode <= 4u ? st->mode : 0u) * 3u];
    buf[0] = m[0]; buf[1] = m[1]; buf[2] = m[2]; buf[3] = ' ';
    buf[4] = st->cur_am ? 'A' : 'F'; buf[5] = 'M';
    buf[6] = (st->rf_tx_freq && st->rf_tx_freq != st->cur_freq)
        ? (st->rf_tx_freq < st->cur_freq ? '-' : '+')
        : (st->rf_tx_ttype ? 'T' : ' ');
    buf[7] = 0;
    gfx_text(114u, 26u, buf, 7u, 1u, st->tx_on ? UI_DANGER : UI_HINT, UI_BG);

    memset(buf, ' ', 24u);
    buf[24] = 0;
    p = p_kv(buf, 'R', st->rx_pkts);
    p = p_kv(p, 'T', st->tx_pkts);
    p_kv(p, 'S', st->rssi_db);
    flush_row(buf, 46u, UI_OK);

    buf[0] = st->audio_en ? 'P' : (st->spk_on ? 'S' : 'O');
    p = p_kv(buf + 1u, st->tx_on ? 'M' : 'P', st->tx_on ? st->bk_mic_lvl : st->peak_pct);
    p_kv(p, 'E', st->adc_err);
    flush_row(buf, 60u, UI_TEXT);
}

unsigned module_main(const struct h9_api *api, unsigned self)
{
    (void)api; (void)self;
    if (PL_RF_ASLEEP) pl_wake();
    if (pl_read_reg(0x30u) & TX_ON) return 0u;

    struct pl_state *st = pl_alloc(sizeof *st);
    if (!st) return 0u;
    memset(st, 0, sizeof *st);
    capture_radio(&st->saved);
    st->cur_freq = clamp_rx(PL_FREQ);
    st->tx_freq = st->cur_freq;
    st->cur_am = PL_MOD ? 1u : 0u;
    st->rf_tx_freq = PL_TX_FREQ;
    st->rf_rx_tone = PL_RX_TONE;
    st->rf_rx_ttype = PL_RX_TTYPE;
    st->rf_tx_tone = PL_TX_TONE;
    st->rf_tx_ttype = PL_TX_TTYPE;
    st->rf_bw = PL_BW;
    st->rf_pwr = PL_TX_POWER;
    st->cur_tone = TONE_NONE;
    st->mode = MODE_VFO;
    st->ble_chunk = 20u;
    st->audio_mask = 0u;
    st->rx_gain = 4u;
    st->tx_vol = 24u;
    tune_vfo(st, st->cur_freq, st->cur_am, 0u);
    st->xport = (uint8_t)active_xport();

    draw_chrome();
    draw_ui(st);
    st->ui_tick = PL_TICK;
    gfx_wait_release();

    for (;;) {
        unsigned key = h9_key();
        if (key == H9_KEY_BACK) break;
        if (key != H9_KEY_MENU) st->menu_down = 0u;
        else if (!st->menu_down && !st->tx_on) {
            st->menu_down = 1u;
            st->local_mode = (uint8_t)((st->local_mode + 1u) % 3u);
            st->audio_mask = 0u;
            apply_audio_cfg(st, st->local_mode == 2u, st->local_mode == 1u);
            st->ui_force = 1u;
        }
        if (key != H9_KEY_UP && key != H9_KEY_DOWN) st->nav_down = 0u;
        else if (!st->nav_down && !st->tx_on && st->mode == MODE_VFO && st->local_mode) {
            st->nav_down = 1u;
            uint32_t nf = (key == H9_KEY_UP) ? st->cur_freq + 1250u : st->cur_freq - 1250u;
            audio_rx_stop(st);
            tune_vfo(st, nf, st->cur_am, st->spk_on);
            if (st->audio_en) audio_rx_start(st);
            st->ui_force = 1u;
        }

        unsigned nx = active_xport();
        if (nx != st->xport) {
            if (nx == XPORT_NONE) {
                stop_ptt_if_active(st);
                audio_rx_stop(st);
                st->audio_en = 0u;
            }
            st->xport = (uint8_t)nx;
            if (nx != XPORT_NONE) send_status(st);
            st->dirty = 1u;
            st->ui_force = 1u;
        }

        if (st->tx_on) {
            uint32_t elapsed = (uint32_t)(PL_TICK - st->tx_tick);
            uint32_t max_t = (st->rf_pwr == 2u) ? 3000u : (st->rf_pwr == 1u) ? 6000u : 15000u;
            unsigned expired = st->audio_en
                ? (elapsed >= max_t || (uint32_t)(PL_TICK - st->tx_aud_tick) >= TX_AUDIO_IDLE_TICKS)
                : (elapsed >= TX_WATCHDOG_TICKS);
            if (expired) {
                stop_ptt_if_active(st);
                st->ui_force = 1u;
            }
        }

        while (pop_kiss_in(st)) {
            handle_command(st);
            st->ui_force = 1u;
        }

        poll_hub_ring(st);
        audio_rx_pump(st);
        audio_tx_pump(st);

        if (st->mode == MODE_SPEC && !st->tx_on && st->xport != XPORT_NONE) {
            unsigned batch = st->spec_total - st->spec_pos;
            if (batch > SPEC_CHUNK_BINS) batch = SPEC_CHUNK_BINS;
            uint32_t f = st->spec_start + (uint32_t)st->spec_pos * st->spec_step;
            for (unsigned i = 0u; i < batch; ++i) {
                uint8_t f_uhf = (uint8_t)(f > 29999999u);
                if (f_uhf != st->spec_uhf) enter_spec_band(st, f);
                else tune_spec_raw(st, f);
                st->spec_hdr[12u + i] = (uint8_t)read_db();
                f += st->spec_step;
            }
            put_u16(st->spec_hdr, st->spec_pos);
            put_u16(st->spec_hdr + 2u, st->spec_total);
            put_u32(st->spec_hdr + 4u, st->spec_start);
            put_u32(st->spec_hdr + 8u, st->spec_step);
            send_hl(st, RSP_SPEC_CHUNK, st->spec_hdr, 12u + batch);
            st->spec_pos = (uint16_t)(st->spec_pos + batch);
            if (st->spec_pos >= st->spec_total) st->spec_pos = 0u;
            h9_delay(1u);
        } else if (st->mode == MODE_CATCH && !st->tx_on) {
            unsigned up = pl_read_reg(0x0Du);
            if (!(up & 0x8000u)) {
                uint32_t cand = ((up & 0x07FFu) << 16) | (pl_read_reg(0x0Eu) & 0xFFFFu);
                pl_write_reg(0x32u, 0x0244u);
                unsigned ok = (cand >= MIN_RX && cand <= MAX_RX);
                if (ok && st->catch_band == 1u && cand > 29999999u) ok = 0u;
                if (ok && st->catch_band == 2u && cand <= 29999999u) ok = 0u;
                if (ok) {
                    uint32_t d = cand > st->catch_prev_freq ? cand - st->catch_prev_freq : st->catch_prev_freq - cand;
                    if (st->catch_prev_freq && d <= 10u) {
                        tune_vfo(st, cand, 0u, 0u);
                        h9_delay(3u);
                        unsigned db = read_db();
                        uint16_t t = observed_tone();
                        uint8_t hit[7];
                        put_u32(hit, cand);
                        put_u16(hit + 4u, t);
                        hit[6] = (uint8_t)db;
                        send_hl(st, RSP_CATCH_HIT, hit, 7u);
                        st->catch_prev_freq = 0u;
                        st->dirty = 1u;
                        st->ui_force = 1u;
                    } else {
                        st->catch_prev_freq = cand;
                    }
                } else {
                    st->catch_prev_freq = 0u;
                }
                pl_write_reg(0x32u, 0x0245u);
            }
            if (st->catch_band == 0u && (uint32_t)(PL_TICK - st->catch_filter_tick) >= 120u) {
                st->catch_uhf ^= 1u;
                st->catch_filter_tick = PL_TICK;
                pl_filter(st->catch_uhf ? 43500000u : 14500000u);
            }
            h9_delay(2u);
        } else {
            h9_delay(st->audio_en ? 1u : 2u);
        }

        if ((uint32_t)(PL_TICK - st->status_tick) >= 25u) {
            st->status_tick = PL_TICK;
            if (st->mode != MODE_SPEC && st->mode != MODE_CATCH) {
                st->rssi_db = (uint8_t)read_db();
                st->noise = (uint8_t)(pl_read_reg(0x65u) & 0x7Fu);
                if (st->tx_on) {
                    st->bk_mic_lvl = (uint16_t)(pl_read_reg(0x64u) & 0xFFFFu);
                }
                if (st->mode == MODE_VFO) st->dirty = 1u;
                st->cur_tone = (!st->cur_am && st->mode == MODE_VFO && st->rssi_db >= 40u) ? observed_tone() : TONE_NONE;
            }
            if (st->xport != XPORT_NONE) {
                send_status(st);
                if (st->audio_en || st->tx_on) send_audio_stat(st);
            }
        }

        if (st->ui_force || (st->dirty && (uint32_t)(PL_TICK - st->ui_tick) >= 40u)) {
            st->ui_tick = PL_TICK;
            st->dirty = 0u;
            st->ui_force = 0u;
            draw_ui(st);
        }
    }

    stop_ptt_if_active(st);
    audio_rx_stop(st);
    restore_radio(&st->saved);
    pl_free(st);
    gfx_wait_release();
    return 0u;
}
