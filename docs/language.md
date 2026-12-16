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
| `latency N` | Ticks a packet spends on each cable; it crosses two | 1–5000 | 10 |
| `replay N` | Packets a host may have unacknowledged | 2–32 | 8 |
| `cq N` | Entries in each completion queue | 1–32 | 16 |
| `retry N` | Resends allowed without progress | 0–7 | 3 |
| `rnr_retry N` | Resends allowed when no receive is posted; 7 is no limit | 0–7 | 3 |
| `rnr_delay N` | Ticks to wait before such a resend | 1–10000 | 60 |
| `timeout N` | Ticks of silence before a resend | 1–100000 | above one round trip |
| `psn N` | First packet sequence number | 24 bits | 1000 |
| `slow b N` | Make the switch's port towards a host N times slower than a host's own | 1–64 | 1 |
| `buffer N` | Bytes the switch holds for each host before it drops | 256–1024k | 48k |
| `ecn LOW HIGH [P]` | Mark no packet while the queue holds up to LOW bytes, every packet above HIGH, and a share rising to P percent between | | 4k 12k 50 |
| `ecn off` | Mark nothing | | |
| `pfc STOP GO` | Pause a host once it has STOP bytes queued, and let it go at GO | | 16k 8k |
| `pfc off` | Pause nobody | | |
| `dcqcn on`, `dcqcn off` | Whether marks are answered with notifications, which cut the sender's rate | | on |
| `cnp N` | Least ticks between two notifications | 1–100000 | 50 |
| `rate_timer N` | Ticks between steps of rate recovery | 1–100000 | 55 |
| `rate_bytes N` | Bytes between steps of rate recovery | 1–1024k | 32k |

A read request takes one replay entry however much data it asks for.

## Memory

| Statement | Meaning |
|---|---|
| `reg a.src N [write] [read]` | Register N bytes. `write` and `read` are what the *peer* may do. |
| `reg a.src N readonly` | The same, but not even its own host's NIC may write there |
| `reg a.src N pd 2` | Register in another protection domain. The connection is in 1, so its key is refused. |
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

`write`, `write_imm`, `read` and `send` take two more words at the end.
`unsignaled` asks for no completion unless the request fails. Its place in the
queue is free again once it is acknowledged; real software may reuse it only
after polling a later, signaled completion. `fence` holds
the request back until every earlier READ has finished.

## Faults

The first three count the packets one host sends from that line on,
acknowledgements and read data included. Without a count, the next packet is
hit.

| Statement | Meaning |
|---|---|
| `drop a [N]` | Lose the Nth packet a sends |
| `dup a [N]` | Deliver it twice |
| `delay a N T` | Hold it back for T more ticks |
| `burst b N` | Other hosts send N packets of a kilobyte towards b at once. They fill the switch's queue. Nobody pauses those hosts, so a large burst can overflow it even with `pfc` on. |
