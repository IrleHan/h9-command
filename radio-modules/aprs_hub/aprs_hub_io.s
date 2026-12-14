/* Pinned TD-H9 v1.0.38 stock RF, speaker, PTT, NOR, and KISS TX wrappers.
 * Preserves {rets, r14-r4} around every call. */
    .section .text,"ax",@progbits

    .globl hub_read_reg
hub_read_reg:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e505fe
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_write_reg
hub_write_reg:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5070a
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_retune
hub_retune:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e595b6
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_filter
hub_filter:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e593f2
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_af_select
hub_af_select:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e593e4
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_speaker
hub_speaker:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e52328
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_internal_spk
hub_internal_spk:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e50820
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_wake
hub_wake:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5969c
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_kiss_tx
hub_kiss_tx:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5dbcc
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_scan_ptt
hub_scan_ptt:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e524c6
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_nor_erase
hub_nor_erase:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e50000
    call r4
    {pc, r14-r4} = [sp++]

    .globl hub_nor_prog
hub_nor_prog:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5006e
    call r4
    {pc, r14-r4} = [sp++]
