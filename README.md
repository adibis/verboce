# rnic-sim

A step-by-step simulator of an RDMA NIC, written in Zig and compiled to
WebAssembly for [rnic.io](https://rnic.io).

Two hosts, a and b, each with one NIC, are joined by a switch and share one
Reliable Connection. A short program registers memory and posts work:

```
reg  a.src 4096
reg  b.dst 4096 write
fill a.src count

drop  a 2
write a.src b.dst 4096
poll  a
```

Each step then runs one program line or one hardware event, forwards or
backwards, and every structure that event touched can be inspected. The
statements are listed in [docs/language.md](docs/language.md), and
[examples](examples) holds programs to start from.

On the page, Guide explains the controls and the picture and adds any
statement to the program. A long run tells its routine packets together;
View gives each a step of its own.

## What it models

- SEND, RDMA WRITE, WRITE with immediate and RDMA READ, split into packets
  with real opcodes and wrapping 24-bit sequence numbers.
- The send and receive queues, key table, replay buffer, retry and
  receiver-not-ready timers, and completion queue.
- Acknowledgements, sequence and receiver-not-ready NAKs, go-back-N, partial
  READ retries, and refusals of bad keys and lengths.
- Selective signaling, fences, protection domains and access rights.
- A switch with a queue towards each host, which marks packets (ECN), pauses
  the sender (PFC) and drops what does not fit. Notifications and the DCQCN
  rate limiter close the loop.
- Failure: the queue pair enters its error state and flushes what is left,
  including when its completion queue overflows.
- Real bytes. Memory on both sides can be read at any step.

## What it does not

This is an architectural model, not any vendor's chip. Times are ticks and
predict nothing about a real part. There is one connection, already set up,
and no atomics, context caching, PCIe or address translation. Where hardware may choose, the model takes one simple answer:

- One key serves as both the local and the remote key of a region.
- Answers leave a port before requests.
- An ACK carries no credit count, and the wait after a receiver-not-ready NAK
  is a setting instead of a code in that NAK.
- The switch spreads its marks evenly instead of drawing lots, and its buffer
  is not shared between ports. Only the switch sends pause frames.
- DCQCN follows the 2015 paper, with a gain of 1/16 instead of the 1/256 it
  settles on, so that the estimate moves within a short program. Hyper
  increase, which the paper leaves open, adds a larger fixed step.
- A marked packet that arrives before the next notification is allowed has
  one sent as soon as it is.
- Completions follow the acknowledged sequence number. The message sequence
  number is carried and shown but not needed for that.
- A host whose peer has failed is not told; it finds out by its retries.

## Build

Needs the Zig version in [pins.json](pins.json). Node is used only for the
smoke test.

```sh
zig build test    # unit tests
zig build         # zig-out/bin/rnic-sim.wasm
zig build smoke   # drive that module from Node, alone and through the page's code
zig build web     # the page, the module and the examples in zig-out/web
```

`zig-out/web` is a complete page once it is served over HTTP. To put the
simulator in another page, copy that directory, load `simulator.css` and call
`mount(element, { base, examples })` from `simulator.js`, where `base` is the
address the directory is served from. It fills the height of the window; set
`--rs-height` on the element to give it less.

Run `scripts/precommit-check.sh staged` before a commit; CI runs the same
checks.

## License

MIT
