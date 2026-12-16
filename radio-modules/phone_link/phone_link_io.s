/* Pinned TD-H9 v1.0.38 / v0.1.10-rc.11 stock RF, audio, PTT, BLE wrappers.
 * Preserves {rets, r14-r4} around every call via shared tail trampoline. */
    .section .text,"ax",@progbits

    .macro pl_wrap name, target
    .globl \name
\name:
    [--sp] = {rets, r14-r4}
    r4 = \target
    goto pl_tramp
    .endm

    pl_wrap pl_read_reg,     0x01e505fe
    pl_wrap pl_write_reg,    0x01e5070a
    pl_wrap pl_retune,       0x01e595b6
    pl_wrap pl_filter,       0x01e593f2
    pl_wrap pl_af_select,    0x01e593e4
    pl_wrap pl_speaker,      0x01e52328
    pl_wrap pl_wake,         0x01e5969c
    pl_wrap pl_internal_spk, 0x01e50820
    pl_wrap pl_kiss_tx,      0x01e5dbcc
    pl_wrap pl_ptt_press,    0x01e5b144
    pl_wrap pl_ptt_release,  0x01e5cdec
    pl_wrap pl_ble_send,     0x01e5d2e0
    pl_wrap pl_ble_cccd,     0x01e17c28
    pl_wrap pl_lock,         0x02001634
    pl_wrap pl_unlock,       0x02001650
    pl_wrap pl_bt_int_mic,   0x01e50804
    pl_wrap pl_part_read,    0x01e52cb2

pl_tramp:
    call r4
    {pc, r14-r4} = [sp++]
