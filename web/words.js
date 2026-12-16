// SPDX-License-Identifier: MIT

// How the model's names are said to a reader.

export const HOSTS = ["a", "b"];
const LINE = 65536;

export const hex = (n, width = 4) => "0x" + n.toString(16).toUpperCase().padStart(width, "0");
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const percent = (share) => {
  const n = (share / LINE) * 100;
  return `${n < 10 ? Number(n.toFixed(1)) : Math.round(n)}%`;
};
export const size = (n) => (n >= 1024 && n % 1024 === 0 ? `${n / 1024}k` : String(n));
export const kilobytes = (n) => `${(n / 1024).toFixed(1)} KB`;

export const OPCODES = {
  send_first: [0x00, "SEND First"], send_middle: [0x01, "SEND Middle"], send_last: [0x02, "SEND Last"], send_only: [0x04, "SEND Only"],
  write_first: [0x06, "WRITE First"], write_middle: [0x07, "WRITE Middle"], write_last: [0x08, "WRITE Last"],
  write_last_imm: [0x09, "WRITE Last with Immediate"], write_only: [0x0a, "WRITE Only"], write_only_imm: [0x0b, "WRITE Only with Immediate"],
  read_request: [0x0c, "READ Request"], read_response_first: [0x0d, "READ Response First"],
  read_response_middle: [0x0e, "READ Response Middle"], read_response_last: [0x0f, "READ Response Last"],
  read_response_only: [0x10, "READ Response Only"], acknowledge: [0x11, "Acknowledge"], congestion_notification: [0x81, "CNP"],
};
export const SYNDROMES = {
  ack: [0x1f, "ACK"], receiver_not_ready: [0x2e, "RNR NAK"], sequence_error: [0x60, "NAK, PSN sequence error"],
  invalid_request: [0x61, "NAK, invalid request"], remote_access_error: [0x62, "NAK, remote access error"],
  remote_operation_error: [0x63, "NAK, remote operational error"],
};
export const OPERATIONS = { send: "SEND", write: "RDMA WRITE", write_imm: "RDMA WRITE with immediate", read: "RDMA READ", recv: "RECV" };
export const STATUSES = {
  success: "success", local_protection_error: "local protection error", local_length_error: "local length error",
  remote_access_error: "remote access error", remote_invalid_request: "remote invalid request",
  remote_operation_error: "remote operation error", retry_exceeded: "transport retry counter exceeded",
  rnr_retry_exceeded: "RNR retry counter exceeded", flushed: "flushed",
};
export const WAITING = {
  idle: "nothing to send",
  failed: "the queue pair is in its error state",
  receiver_not_ready: "backing off: the peer had no receive posted",
  replay_full: "waiting for room in the replay buffer",
  too_many_reads: "waiting: too many READs are outstanding",
  fenced: "fenced: an earlier READ has not finished",
  bad_local_buffer: "waiting for older work before failing: a local buffer was refused",
  paused: "held by PFC: the switch has paused this port",
  rate_limited: "held by the rate limiter",
};
export const VIOLATIONS = {
  unknown_key: "no valid entry has that key", wrong_domain: "the region is in another protection domain",
  not_permitted: "the region does not allow it", out_of_bounds: "it runs outside the region",
};
export const PHASES = {
  unlimited: "line rate", fast_recovery: "fast recovery", additive_increase: "additive increase", hyper_increase: "hyper increase",
};

export const isReadData = (opcode) => opcode.startsWith("read_response");
// Packets and the notes about them carry the same two fields.
export const packetName = (p) => (p.opcode === "acknowledge" ? SYNDROMES[p.syndrome][1] : OPCODES[p.opcode][1]);
export const packetLabel = (p) => (p.opcode === "congestion_notification" ? "a CNP" : `${packetName(p)}, PSN ${p.psn ?? p.value}`);
const host = (say) => ({ say: (n) => `Host ${HOSTS[n.host]} ${say(n)}.` });
const inSwitch = (say) => ({ say: (n) => `The switch ${say(n)}.` });

// The sentence for each kind of note, and whether it is bad news.
export const NOTES = {
  work_posted: host((n) => `posts WQE ${n.value} (${plural(n.bytes, "byte")}) to its send queue and rings the doorbell`),
  receive_posted: host((n) => `posts receive WQE ${n.value} (${plural(n.bytes, "byte")})`),
  completion_polled: host((n) => `polls the CQE of WQE ${n.value}: ${STATUSES[n.status]}`),
  work_fetched: host((n) => `fetches WQE ${n.value} from the send queue`),
  payload_read: host((n) => `reads ${plural(n.bytes, "byte")} from memory at ${hex(n.value)}`),
  packet_sent: host((n) => `sends ${packetLabel(n)}`),
  packet_resent: host((n) => `resends ${packetLabel(n)}`),
  packet_lost: { bad: true, say: (n) => `The cable loses ${packetLabel(n)}, from host ${HOSTS[n.host]}.` },
  packet_duplicated: { say: (n) => `${packetLabel(n)} from host ${HOSTS[n.host]} is duplicated on the cable.` },
  packet_delayed: { say: (n) => `${packetLabel(n)} from host ${HOSTS[n.host]} is held up on the cable.` },
  packet_arrived: host((n) => `receives ${packetLabel(n)}`),
  packet_ignored: host((n) => `ignores PSN ${n.value}`),
  duplicate_seen: host((n) => `has seen PSN ${n.value} before, and only answers it again`),
  gap_seen: { ...host((n) => `expected an earlier packet than PSN ${n.value}, and drops it`), bad: true },
  receive_missing: { ...host((n) => `has no receive posted for PSN ${n.value}`), bad: true },
  receive_taken: host((n) => `uses receive WQE ${n.value} for this message`),
  key_accepted: host((n) => `finds key ${hex(n.value)} valid for this access`),
  key_refused: { ...host((n) => `refuses key ${hex(n.value)}: ${VIOLATIONS[n.violation]}`), bad: true },
  payload_written: host((n) => `writes ${plural(n.bytes, "byte")} to memory at ${hex(n.value)}`),
  acknowledged: host((n) => `frees the replay entry of PSN ${n.value}`),
  went_back: host((n) => `goes back to PSN ${n.value}`),
  timer_expired: { ...host((n) => `has waited too long for an answer to PSN ${n.value}: the retry timer expires`), bad: true },
  wait_over: host(() => "has finished its RNR back-off"),
  completion_written: host((n) => `writes the CQE of WQE ${n.value}: ${STATUSES[n.status]}`),
  completion_lost: { ...host((n) => `has no room in its completion queue for the CQE of WQE ${n.value}`), bad: true },
  pair_failed: { ...host(() => "moves its queue pair to the error state"), bad: true },
  packet_queued: inSwitch((n) => `queues ${packetLabel(n)} towards host ${HOSTS[1 - n.host]}`),
  packet_marked: inSwitch((n) => `queues ${packetLabel(n)} and marks it CE: the queue has passed its ECN threshold`),
  packet_dropped: { ...inSwitch((n) => `has no room left and drops ${packetLabel(n)}`), bad: true },
  packet_forwarded: inSwitch((n) => `sends ${packetLabel(n)} on to host ${HOSTS[1 - n.host]}`),
  other_queued: inSwitch((n) => `queues another host's packet towards host ${HOSTS[n.host]}`),
  other_forwarded: inSwitch((n) => `sends another host's packet on to host ${HOSTS[n.host]}`),
  other_dropped: inSwitch(() => "has no room left and drops another host's packet"),
  pause_sent: { ...inSwitch((n) => `holds ${kilobytes(n.bytes)} from host ${HOSTS[n.host]}, past XOFF, and sends it a PFC pause`), bad: true },
  unpause_sent: inSwitch((n) => `is down to ${kilobytes(n.bytes)} from host ${HOSTS[n.host]}, below XON, and lets it go on`),
  pause_arrived: { ...host(() => "receives the PFC pause and stops sending data"), bad: true },
  unpause_arrived: host(() => "may send data again"),
  congestion_seen: host((n) => `sees the CE mark on PSN ${n.value} and owes its sender a CNP`),
  rate_cut: { ...host((n) => `cuts its sending rate to ${percent(n.value)}`), bad: true },
  rate_raised: host((n) => `raises its sending rate to ${percent(n.value)}`),
};
export const noteText = (n) => {
  const text = NOTES[n.kind].say(n);
  return text[0].toUpperCase() + text.slice(1);
};
export const isBad = (n) => NOTES[n.kind].bad === true || (n.kind === "completion_written" && n.status !== "success");

// Where the model is simpler than a real NIC, for a reader to know.
export const LEFT_OUT = [
  ["Time", "Ticks only order events. They predict nothing about a real part."],
  ["Queue entries and keys", "The WQE fields follow the mlx5 layout; other vendors arrange them differently. One key serves as lkey and rkey."],
  ["Unsignaled work", "Its queue slot is free again once it is acknowledged. Real software may reuse it only after it has polled a later, signaled completion."],
  ["Receiver not ready", "A real responder chooses the wait and sends it in the RNR NAK. Here the setting rnr_delay decides."],
  ["Credits", "ACKs carry no credit count. A real QP with its own receive queue reports how many receives are posted."],
  ["PFC", "A pause lasts until the resume. A real one names a time and runs out unless it is repeated. Only host a and host b are ever paused, so bursts from other hosts can overflow the buffer with PFC on."],
  ["ECN", "The switch spreads its marks evenly instead of drawing lots. Kmax is far lower and Pmax far higher than the 200 KB and 1% of the DCQCN paper, to suit short programs."],
  ["DCQCN", "It follows the 2015 paper with a gain of 1/16 in place of 1/256 and a short byte counter, so that a short program shows it working. Two choices are this model's own: the floor of 1/16 of line rate, and alpha starting again at 1 once the rate is back at line rate."],
  ["Failure", "With no receive posted, a responder whose QP fails has no completion to show for it. Real software learns of it from an asynchronous event."],
  ["Not here at all", "More than one connection, setting a connection up, atomics, context caches, PCIe and address translation."],
];

// The blocks of the drawing: name, what each does, and what its second line
// says between steps.
export const BOXES = {
  sq: ["Send Q", "requests that software has posted", "requests not yet finished"],
  cq: ["Completion Q", "results waiting for software to poll them", "entries used, and the size of the queue"],
  rq: ["Receive Q", "buffers posted for SENDs and immediates", "buffers still free"],
  memory: ["Memory", "the host's registered buffers", "bytes registered"],
  fetch: ["WQE Fetch", "takes the next request from the send queue", "the request in hand, and how many of its packets are built"],
  limiter: ["Rate Limiter", "holds packets back to the rate DCQCN allows", "share of the line rate"],
  build: ["Packet Build", "adds the headers and hands the packet to the port", "the next PSN to send, or paused"],
  keys: ["MR / Key Table", "checks each access against its region", "keys that are valid"],
  dma: ["DMA Engine", "moves data between host memory and the NIC", "bytes moved so far, both ways"],
  replay: ["Replay / Retry", "remembers packets until they are acknowledged", "entries used, and the size of the buffer"],
  cqe: ["CQE Gen", "writes a completion when a request ends", "completions written"],
  psn: ["PSN Check", "accepts only the next packet in order", "the PSN it waits for"],
  parse: ["RX Parser", "reads the headers of each arriving packet", "the last packet that arrived"],
  context: ["QP Context", "the state of the connection at this host", "RTS, ready to send, or ERROR"],
  respond: ["Response Gen", "makes ACKs, NAKs and READ data", "the last answer sent"],
  cnp: ["CNP Gen", "answers CE marks with a notification", "notifications sent"],
};
