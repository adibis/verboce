// SPDX-License-Identifier: MIT

// How the model's names are said to a reader, and which block each event
// belongs to.

export const HOSTS = ["a", "b"];
const LINE = 65536;

export const hex = (n, width = 4) => "0x" + n.toString(16).toUpperCase().padStart(width, "0");
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const percent = (share) => `${Math.round((share / LINE) * 100)}%`;
export const size = (n) => (n >= 1024 && n % 1024 === 0 ? `${n / 1024}k` : String(n));
export const kilobytes = (n) => `${(n / 1024).toFixed(1)} KB`;
export const ticksLeft = (at, now) => `${Math.max(0, at - now)} ticks`;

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
// The long form explains; the short one has to fit a block.
export const WAITING = {
  idle: ["nothing to send", "idle"],
  failed: ["the queue pair is in its error state", "QP in error"],
  receiver_not_ready: ["backing off: the peer had no receive posted", "RNR back-off"],
  replay_full: ["waiting for room in the replay buffer", "replay full"],
  too_many_reads: ["waiting: too many READs are outstanding", "READ limit"],
  fenced: ["fenced: an earlier READ has not finished", "fenced"],
  bad_local_buffer: ["waiting for older work before failing: a local buffer was refused", "bad lkey"],
  paused: ["held by PFC: the switch has paused this port", "PFC pause"],
  rate_limited: ["held by the rate limiter", "rate limited"],
};
export const VIOLATIONS = {
  unknown_key: "no valid entry has that key", wrong_domain: "the region is in another protection domain",
  not_permitted: "the region does not allow it", out_of_bounds: "it runs outside the region",
};
export const PHASES = {
  unlimited: "line rate", fast_recovery: "fast recovery", additive_increase: "additive increase", hyper_increase: "hyper increase",
};

const isReadData = (opcode) => opcode.startsWith("read_response");
// Packets and the notes about them carry the same two fields.
export const packetName = (p) => (p.opcode === "acknowledge" ? SYNDROMES[p.syndrome][1] : OPCODES[p.opcode][1]);
const packetLabel = (p) => (p.opcode === "congestion_notification" ? "a CNP" : `${packetName(p)}, PSN ${p.psn ?? p.value}`);
export function packetClass(p) {
  if (p.opcode === "acknowledge") return p.syndrome === "ack" ? "ack" : "nak";
  if (p.opcode === "congestion_notification") return "cnp";
  return p.opcode === "read_request" ? "request" : "data";
}

const sentBy = (n) => {
  if (n.opcode === "congestion_notification") return ["cnp", "build"];
  return n.opcode === "acknowledge" || isReadData(n.opcode) ? ["respond", "build"] : ["build", "replay"];
};
const receivedBy = (n) => {
  if (n.opcode === "congestion_notification") return ["parse", "limiter"];
  return n.opcode === "acknowledge" ? ["parse", "replay"] : ["parse", "psn"];
};
const host = (blocks, say) => ({ blocks, say: (n) => `Host ${HOSTS[n.host]} ${say(n)}.` });
const inSwitch = (say) => ({ blocks: ["switch"], say: (n) => `The switch ${say(n)}.` });

// Each kind of note: the blocks it lights, and the sentence for it.
export const NOTES = {
  work_posted: host(["sq"], (n) => `posts WQE ${n.value} (${plural(n.bytes, "byte")}) to its send queue and rings the doorbell`),
  receive_posted: host(["rq"], (n) => `posts receive WQE ${n.value} (${plural(n.bytes, "byte")})`),
  completion_polled: host(["cq"], (n) => `polls the CQE of WQE ${n.value}: ${STATUSES[n.status]}`),
  work_fetched: host(["sq", "fetch"], (n) => `fetches WQE ${n.value} from the send queue`),
  payload_read: host(["dma", "memory"], (n) => `reads ${plural(n.bytes, "byte")} from memory at ${hex(n.value)}`),
  packet_sent: host(sentBy, (n) => `sends ${packetLabel(n)}`),
  packet_resent: host(sentBy, (n) => `resends ${packetLabel(n)}`),
  packet_lost: { blocks: ["wire"], bad: true, say: (n) => `The cable loses ${packetLabel(n)}, from host ${HOSTS[n.host]}.` },
  packet_duplicated: { blocks: ["wire"], say: (n) => `${packetLabel(n)} from host ${HOSTS[n.host]} is duplicated on the cable.` },
  packet_delayed: { blocks: ["wire"], say: (n) => `${packetLabel(n)} from host ${HOSTS[n.host]} is held up on the cable.` },
  packet_arrived: host(receivedBy, (n) => `receives ${packetLabel(n)}`),
  packet_ignored: host(["parse"], (n) => `ignores PSN ${n.value}`),
  duplicate_seen: host(["psn"], (n) => `has seen PSN ${n.value} before, and only answers it again`),
  gap_seen: { ...host(["psn"], (n) => `expected an earlier packet than PSN ${n.value}, and drops it`), bad: true },
  receive_missing: { ...host(["psn", "rq"], (n) => `has no receive posted for PSN ${n.value}`), bad: true },
  receive_taken: host(["psn", "rq"], (n) => `uses receive WQE ${n.value} for this message`),
  key_accepted: host(["keys", "dma"], (n) => `finds key ${hex(n.value)} valid for this access`),
  key_refused: { ...host(["keys"], (n) => `refuses key ${hex(n.value)}: ${VIOLATIONS[n.violation]}`), bad: true },
  payload_written: host(["dma", "memory"], (n) => `writes ${plural(n.bytes, "byte")} to memory at ${hex(n.value)}`),
  acknowledged: host(["replay"], (n) => `frees the replay entry of PSN ${n.value}`),
  went_back: host(["replay"], (n) => `goes back to PSN ${n.value}`),
  timer_expired: { ...host(["replay"], (n) => `has waited too long for an answer to PSN ${n.value}: the retry timer expires`), bad: true },
  wait_over: host(["fetch"], () => "has finished its RNR back-off"),
  completion_written: host(["cqe", "cq"], (n) => `writes the CQE of WQE ${n.value}: ${STATUSES[n.status]}`),
  completion_lost: { ...host(["cqe", "cq"], (n) => `has no room in its completion queue for the CQE of WQE ${n.value}`), bad: true },
  pair_failed: { ...host(["context"], () => "moves its queue pair to the error state"), bad: true },
  packet_queued: inSwitch((n) => `queues ${packetLabel(n)} towards host ${HOSTS[1 - n.host]}`),
  packet_marked: inSwitch((n) => `queues ${packetLabel(n)} and marks it CE: the queue has passed its ECN threshold`),
  packet_dropped: { ...inSwitch((n) => `has no room left and drops ${packetLabel(n)}`), bad: true },
  packet_forwarded: inSwitch((n) => `sends ${packetLabel(n)} on to host ${HOSTS[1 - n.host]}`),
  other_queued: inSwitch((n) => `queues another host's packet towards host ${HOSTS[n.host]}`),
  other_forwarded: inSwitch((n) => `sends another host's packet on to host ${HOSTS[n.host]}`),
  other_dropped: inSwitch(() => "has no room left and drops another host's packet"),
  pause_sent: { ...inSwitch((n) => `holds ${kilobytes(n.bytes)} from host ${HOSTS[n.host]}, past XOFF, and sends it a PFC pause`), bad: true },
  unpause_sent: inSwitch((n) => `is down to ${kilobytes(n.bytes)} from host ${HOSTS[n.host]}, below XON, and lets it go on`),
  pause_arrived: { ...host(["build"], () => "receives the PFC pause and stops sending data"), bad: true },
  unpause_arrived: host(["build"], () => "may send data again"),
  congestion_seen: host(["parse", "cnp"], (n) => `sees the CE mark on PSN ${n.value} and owes its sender a CNP`),
  rate_cut: { ...host(["limiter"], (n) => `cuts its sending rate to ${percent(n.value)}`), bad: true },
  rate_raised: host(["limiter"], (n) => `raises its sending rate to ${percent(n.value)}`),
};
export const noteBlocks = (n) => {
  const { blocks } = NOTES[n.kind];
  return typeof blocks === "function" ? blocks(n) : blocks;
};
export const noteText = (n) => {
  const text = NOTES[n.kind].say(n);
  return text[0].toUpperCase() + text.slice(1);
};
export const isBad = (n) => NOTES[n.kind].bad === true || (n.kind === "completion_written" && n.status !== "success");
// One line has to stand for a step in the list of steps: what went wrong if
// anything did, else the packet, else whatever came first.
export const headline = (notes) => notes.find(isBad) ?? notes.find((n) => n.kind === "packet_marked" || n.kind === "packet_sent" || n.kind === "packet_resent") ?? notes[0];

export const STATEMENTS = [
  ["Memory", [
    ["reg a.src 4096 write read", "Register memory. write and read are what the peer may do"],
    ["reg a.src 4096 readonly", "Not even its own host's NIC may write there"],
    ["reg a.src 4096 pd 2", "Register in a protection domain the connection is not in"],
    ["fill a.src count", "Fill with 0, 1, 2, … or with one byte"],
    ["dereg b.dst", "Withdraw a registration"],
  ]],
  ["Work", [
    ["write a.src b.dst 4096", "RDMA WRITE"],
    ["write_imm a.src b.dst 4096 7", "RDMA WRITE with immediate"],
    ["read a.dst b.src 4096", "RDMA READ, local region first"],
    ["send a.src 4096", "SEND"],
    ["recv b.inbox 4096", "Post a receive"],
    ["… fence, … unsignaled", "Words that may end any of these but recv"],
    ["poll a 2", "Wait for two completions"],
    ["wait 50", "Let time pass"],
  ]],
  ["Faults and load", [
    ["drop a 2", "Lose the second packet a sends from here on"],
    ["dup a 2", "Deliver it twice"],
    ["delay a 2 500", "Deliver it 500 ticks late"],
    ["burst b 12", "Other hosts send b twelve packets at once"],
  ]],
  ["Settings, before everything else", [
    ["mtu, latency, replay, cq, psn", "Sizes and the first PSN"],
    ["timeout, retry, rnr_retry, rnr_delay", "Retry timers and counters"],
    ["slow b 4", "The switch's port towards b is four times slower"],
    ["buffer 48k", "Room in the switch for each host"],
    ["pfc 16k 8k, pfc off", "XOFF and XON"],
    ["ecn 4k 12k 50, ecn off", "Kmin, Kmax and Pmax in percent"],
    ["dcqcn off", "No notifications and no rate control"],
    ["cnp, rate_timer, rate_bytes", "DCQCN intervals"],
  ]],
];
