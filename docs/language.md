# The program language

One statement per line. `#` starts a comment, commas count as spaces, and
numbers are decimal, hexadecimal after `0x`, or multiples of 1024 with a `k`.

The two hosts are `a` and `b`. A region's name starts with its host, as in
`a.src`, and `a.src+1024` is a place inside it. A length left out means the
rest of the local region. A length may run past the end of a region; the
hardware then refuses the access, which is often what a program is there to
show.

## Settings

These come before everything else.

| Statement | Meaning | Range | Default |
|---|---|---|---|
| `mtu N` | Largest payload in one packet | 256, 512, 1024, 2048, 4096 | 1024 |
| `latency N` | Ticks a packet spends on the wire | 1–5000 | 20 |
| `replay N` | Packets a host may have unacknowledged | 2–32 | 8 |
| `cq N` | Entries in each completion queue | 1–32 | 16 |
| `retry N` | Resends allowed without progress | 0–7 | 3 |
| `rnr_retry N` | Resends allowed when no receive is posted; 7 is no limit | 0–7 | 3 |
| `rnr_delay N` | Ticks to wait before such a resend | 1–10000 | 60 |
| `timeout N` | Ticks of silence before a resend | 1–100000 | above one round trip |
| `psn N` | First packet sequence number | 24 bits | 1000 |

A read request takes one replay entry however much data it asks for.

## Memory

| Statement | Meaning |
|---|---|
| `reg a.src N [write] [read]` | Register N bytes. `write` and `read` are what the *peer* may do. |
| `dereg a.src` | Withdraw the registration. Its key stops working. |
| `fill a.src N` | Set every byte to N |
| `fill a.src count` | Set the bytes to 0, 1, 2, … |

## Work

| Statement | Meaning |
|---|---|
| `write a.src b.dst [N]` | RDMA WRITE from a to b |
| `write_imm a.src b.dst N [V]` | The same, and deliver the value V with a receive completion |
| `read a.dst b.src [N]` | RDMA READ from b to a. The local region still comes first. |
| `send a.src [N]` | SEND into whichever receive the peer posted first |
| `recv b.inbox [N]` | Post a receive |
| `poll a [N]` | Wait for N completions on a and take them |
| `wait N` | Let N ticks pass |

Every work request produces a completion.

## Faults

Each counts the packets one host sends from that line on, acknowledgements
and read data included. Without a count, the next packet is hit.

| Statement | Meaning |
|---|---|
| `drop a [N]` | Lose the Nth packet a sends |
| `dup a [N]` | Deliver it twice |
| `delay a N T` | Hold it back for T more ticks |
