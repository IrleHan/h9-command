/* Pinned TD-H9 v1.0.38 stock RF and speaker primitives for FREQ CATCH.
 * Matches modules/band_scope/band_scope_io.s; preserves {rets, r14-r4}. */
    .section .text,"ax",@progbits

    .globl catch_read_reg
catch_read_reg:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e505fe
    call r4
    {pc, r14-r4} = [sp++]

    .globl catch_write_reg
catch_write_reg:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5070a
    call r4
    {pc, r14-r4} = [sp++]

    .globl catch_retune
catch_retune:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e595b6
    call r4
    {pc, r14-r4} = [sp++]

    .globl catch_filter
catch_filter:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e593f2
    call r4
    {pc, r14-r4} = [sp++]

    .globl catch_internal_spk
catch_internal_spk:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e50820
    call r4
    {pc, r14-r4} = [sp++]

    .globl catch_speaker
catch_speaker:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e52328
    call r4
    {pc, r14-r4} = [sp++]

    .globl catch_wake
catch_wake:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e5969c
    call r4
    {pc, r14-r4} = [sp++]
