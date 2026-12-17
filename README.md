# Verboce

A step-by-step RoCEv2 simulator, written in Zig and compiled to WebAssembly. It
is the companion to [rnic.io](https://rnic.io), a book on how an RDMA NIC works
inside.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/simulator-dark.png">
  <img alt="The simulator partway through a paused transfer. Two hosts, each with a NIC drawn as blocks, stand on either side of a switch. A graph above the switch shows its queue rising past XOFF and draining while the sender is paused. Below are the program and the sequence numbers of each side." src="docs/images/simulator-light.png">
</picture>

Two hosts, a and b, each with one NIC, are joined by a switch and share one
Reliable Connection. You write a short program, and the page shows what each
part of the hardware does with it, one step at a time, forwards or backwards.

## Run it

You need [Zig](https://ziglang.org/download/) at the version in
[pins.json](pins.json), and Python or any other web server.

```sh
zig build web
python3 -m http.server 8000 -d zig-out/web
```

Then open <http://localhost:8000>. Opening the file directly does not work,
because browsers refuse to load modules that way.

## Write a program

This one loses the second packet of a transfer and recovers:

```
reg  a.src 4096          # memory for a to send from
reg  b.dst 4096 write    # memory a may write into
fill a.src count

drop  a 2                # lose the second packet a sends
write a.src b.dst 4096
poll  a                  # wait for the completion
```

**Add a line** lists every statement with its range and default, and puts the
one you pick where it belongs. **Guide**, or the `?` key, explains the
controls and the picture. [docs/language.md](docs/language.md) is the full
reference.

You can also click a packet on a cable and press **Lose this packet**, without
changing the program. A long run tells its routine packets together; **View** can give
each a step of its own.

The page comes with these [examples](examples). Each says what to watch, and
suggests changes that one click makes; the page then compares the two runs.

| | |
|---|---|
| Moving data | [A WRITE](examples/write.roce), [a WRITE that tells the other side](examples/immediate.roce), [a fence](examples/fence.roce) |
| Loss and retry | [A lost packet](examples/lost-packet.roce), [a lost acknowledgement](examples/lost-ack.roce), [a READ that loses data](examples/read.roce), [a small replay buffer](examples/small-replay.roce) |
| Congestion | [Neither PFC nor DCQCN](examples/overflow.roce), [PFC alone](examples/pause.roce), [PFC without enough headroom](examples/headroom.roce), [ECN and DCQCN](examples/congestion.roce), [a burst from other hosts](examples/burst.roce) |
| Refusals | [No receive posted](examples/receiver-not-ready.roce), [a refused key](examples/refused-key.roce) |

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

## What it leaves out

This is an architectural model, not any vendor's chip. Times are ticks and
predict nothing about a real part. There is one connection, already set up,
and no atomics, context caching, PCIe or address translation. Where hardware
may choose, the model takes one simple answer:

- One key serves as both the local and the remote key of a region.
- Answers leave a port before requests.
- An ACK carries no credit count, and the wait after a receiver-not-ready NAK
  is a setting instead of a code in that NAK.
- The switch spreads its marks evenly instead of drawing lots, and its buffer
  is not shared between ports. Only the switch sends pause frames.
- DCQCN follows the 2015 paper, with a gain of 1/16 instead of the 1/256 it
  settles on, so that the estimate moves within a short program. Hyper
  increase, which the paper leaves open, adds a larger fixed step.
- Completions follow the acknowledged sequence number. The message sequence
  number is carried and shown but not needed for that.
- A host whose peer has failed is not told; it finds out by its retries.

## How it is built

The core in [src](src) is plain Zig. It allocates nothing, calls no operating
system and draws nothing at random, so a program always runs the same way and
stepping back is running again with one step fewer. The page in [web](web) is
JavaScript modules without a framework or a build step. It draws the state the
core reports as JSON.

| Where | What |
|---|---|
| [src/sim.zig](src/sim.zig) | The two hosts, the clock and what happens next |
| [src/requester.zig](src/requester.zig), [src/responder.zig](src/responder.zig) | The sending and receiving sides of the transport |
| [src/network_switch.zig](src/network_switch.zig), [src/rate_limiter.zig](src/rate_limiter.zig) | Marking, pausing and dropping; DCQCN |
| [src/program.zig](src/program.zig), [src/session.zig](src/session.zig) | The language, and running a program in steps |
| [web/story.js](web/story.js) | Groups a run into steps and puts each into words |
| [web/stage.js](web/stage.js), [web/panels.js](web/panels.js) | The picture, and the tables below it |
| [tests](tests) | Unit tests, random runs, and every example told from start to end |
| [proofs](proofs) | Lean proofs of three pieces of arithmetic |

```sh
zig build test    # unit tests
zig build         # zig-out/bin/verboce.wasm
zig build smoke   # drive that module from Node, alone and through the page's code
zig build web     # the page, the module and the examples in zig-out/web
```

Only `smoke` needs Node.

## Put it in another page

Copy `zig-out/web`, load its `simulator.css`, and call `mount` from its
`simulator.js`:

```js
import { mount } from "/simulator/simulator.js";

await mount(document.getElementById("simulator"), {
  base: new URL("/simulator/", location.href),
});
```

`base` is the address the copy is served from, ending in a slash. The menu
offers what `examples/examples.json` lists, with the text shown beside each
example. The first one is opened, or the one named by `start`. With `onChoose`, a
function, choosing from the menu calls it with the file name instead, so that
each example can have a page of its own. `links` then lists further reading
for it, each a `title` and an `href`, and `home` is the address of the page
that lists the examples. The simulator fills the height of the window; set
`--rs-height` on the element to give it less.

## Contributing

Reports of anything the model gets wrong are especially welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). The font in [web/fonts](web/fonts), Iosevka, is under the
[SIL Open Font License](web/fonts/OFL.txt).
