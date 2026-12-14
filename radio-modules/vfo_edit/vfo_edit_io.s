/* Pinned TD-H9 v1.0.38 partition 4 storage & RF reload wrappers for VFO EDIT.
 * Preserves {rets, r14-r4} around every call. */
    .section .text,"ax",@progbits

    .globl ve_part_read
ve_part_read:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e52cb2
    call r4
    {pc, r14-r4} = [sp++]

    .globl ve_part_write
ve_part_write:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e50128
    call r4
    {pc, r14-r4} = [sp++]

    .globl ve_reload_native
ve_reload_native:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e7198c
    call r4
    r4 = 0x01e71e30
    call r4
    r4 = 0x01e72b2c
    call r4
    r4 = 0x01e50b7c
    call r4
    r0 = 0
    {pc, r14-r4} = [sp++]

    .globl ve_retune
ve_retune:
    [--sp] = {rets, r14-r4}
    r4 = 0x01e58e3e
    r0 = 0
    call r4
    {pc, r14-r4} = [sp++]
