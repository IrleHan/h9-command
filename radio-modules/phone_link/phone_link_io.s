/* Pinned TD-H9 v1.0.38 / v0.1.10-rc.11 stock RF, audio, PTT, BLE wrappers.
 * Preserves {rets, r14-r4} around every call. */
    .section .text,"ax",@progbits

    .globl pl_read_reg
pl_read_reg:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e505fe
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_write_reg
pl_write_reg:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5070a
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_retune
pl_retune:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e595b6
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_filter
pl_filter:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e593f2
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_af_select
pl_af_select:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e593e4
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_speaker
pl_speaker:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e52328
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_wake
pl_wake:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5969c
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_internal_spk
pl_internal_spk:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e50820
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_kiss_tx
pl_kiss_tx:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5dbcc
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_ptt_press
pl_ptt_press:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5b144
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_ptt_release
pl_ptt_release:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5cdec
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_ble_send
pl_ble_send:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5d2e0
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_ble_cccd
pl_ble_cccd:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e17c28
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_lock
pl_lock:
    [--sp] = {rets, r14-r4}
    r4 = 0x02001634
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_unlock
pl_unlock:
    [--sp] = {rets, r14-r4}
    r4 = 0x02001650
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_bt_int_mic
pl_bt_int_mic:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e50804
    call r4
    {pc, r14-r4} = [sp++]

    .globl pl_part_read
pl_part_read:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e52cb2
    call r4
    {pc, r14-r4} = [sp++]
