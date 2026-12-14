/* Pinned TD-H9 v1.0.38 stock RF and speaker primitives for SMART SCAN.
 * Matches modules/band_scope/band_scope_io.s; preserves {rets, r14-r4}. */
    .section .text,"ax",@progbits

    .globl scan_read_reg
scan_read_reg:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e505fe
    call r4
    {pc, r14-r4} = [sp++]

    .globl scan_write_reg
scan_write_reg:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5070a
    call r4
    {pc, r14-r4} = [sp++]

    .globl scan_retune
scan_retune:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e595b6
    call r4
    {pc, r14-r4} = [sp++]

    .globl scan_filter
scan_filter:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e593f2
    call r4
    {pc, r14-r4} = [sp++]

    .globl scan_internal_spk
scan_internal_spk:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e50820
    call r4
    {pc, r14-r4} = [sp++]

    .globl scan_speaker
scan_speaker:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e52328
    call r4
    {pc, r14-r4} = [sp++]

    .globl scan_wake
scan_wake:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5969c
    call r4
    {pc, r14-r4} = [sp++]
