# rnic-sim

A step-by-step simulator of an RDMA NIC, written in Zig and compiled to
WebAssembly for [rnic.io](https://rnic.io).

Two hosts, a and b, each with one NIC, are joined by one link and share one
Reliable Connection. A short program registers memory and posts work. Each
step then runs one program line or one hardware event, and every structure
that event touched can be inspected.

It models what the InfiniBand specification makes visible and the structures
the book describes. It does not model a vendor's chip: times are ticks, not
nanoseconds, and no timing here predicts a real part.
