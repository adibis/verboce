// SPDX-License-Identifier: MIT

// Turns the events of a run into beats, the steps a reader takes: one place
// acts on one packet, with its direct consequence. Each beat knows what to
// say, which blocks it walks through, and whose state it changes.

import { HOSTS, hex, isBad, isReadData, kilobytes, noteText, OPCODES, percent, plural, size, STATUSES, SYNDROMES, VIOLATIONS } from "./words.js";

// These only carry a packet along. They play as movement in the next beat.
const CARRIED = new Set(["packet_queued", "packet_forwarded", "other_forwarded"]);
const REPLIES = new Set(["acknowledge", "congestion_notification"]);
const IN_SWITCH = new Set(["packet_marked", "packet_dropped", "pause_sent", "unpause_sent", "other_queued", "other_dropped"]);
const isSend = (n) => n.kind === "packet_sent" || n.kind === "packet_resent";

/** What kind of frame a note is about. PFC frames carry no packet. */
const frameOf = (state, note) => state.wire.find((f) => f.id === note.flight)?.frame ?? "roce";

// Up to this many beats, each packet gets one of its own. A longer run tells
// the routine ones together.
const SHORT_RUN = 30;
// The longest text that still fits two lines.
export const MAX_TEXT = 158;

/** Groups recorded states. A beat runs from one state's index to another's.
    "every" keeps a beat for each packet however long the run. */
export function beatsOf(states, source, every = false) {
  const lines = source.split("\n");
  const beats = [];
  let from = null;
  // Only the first mark of an episode stops the story.
  let marking = false;
  for (let i = 1; i < states.length; i++) {
    const state = states[i];
    const notes = state.notes;
    const last = beats.at(-1);
    if (state.byHand) {
      // The state keeps the notes of the step before, which has been told.
      beats.push({ from: i - 1, to: i, notes: notes.slice(-1), byHand: true, frame: frameOf(states[i - 1], notes.at(-1)) });
      continue;
    }
    if (state.ports.every((port) => port.bytes < state.config.marking.low)) marking = false;
    const carries = notes.length > 0 && notes.every((n) => CARRIED.has(n.kind) || n.kind === "wait_over" || (n.kind === "packet_marked" && marking));
    if (notes.some((n) => n.kind === "packet_marked")) marking = true;
    if (notes.length === 0) {
      const statement = lines[states[i - 1].line - 1].split("#")[0].trim();
      if (last?.setup && from === null) {
        last.to = i;
        last.setup.push(statement);
      } else {
        beats.push({ from: from ?? i - 1, to: i, notes, setup: [statement] });
        from = null;
      }
      continue;
    }
    // An answer sent at once belongs to the packet that asked for it.
    const answers = from === null && last && !last.setup && !last.byHand && state.now === states[last.to].now && REPLIES.has(notes[0].opcode) && isSend(notes[0])
      && last.notes.some((n) => n.kind === "packet_arrived" && n.host === notes[0].host);
    if (answers) {
      last.to = i;
      last.notes = [...last.notes, ...notes];
      continue;
    }
    from ??= i - 1;
    if (carries && i < states.length - 1) continue;
    // Keep what was carried with a timeout's back-off, so that it can be told.
    beats.push({ from, to: i, notes, waited: states.slice(from + 1, i).some((s) => s.notes.some((n) => n.kind === "wait_over")) });
    from = null;
  }
  let notified = false;
  let sending = false;
  const complaint = [null, null];
  for (const beat of beats) {
    beat.bad = beat.notes.some(isBad);
    beat.parts = [beat];
    beat.place = beat.notes.length === 0 ? 0 : beat.notes.some((n) => IN_SWITCH.has(n.kind)) ? "switch" : beat.notes[0].host;
    // The first notification is the moment the loop closes.
    const notifies = beat.notes.some((n) => n.opcode === "congestion_notification" && isSend(n));
    beat.lead = notifies && !notified ? "DCQCN" : null;
    notified ||= notifies;
    const rates = [beat.from, beat.to].map((i) => states[i].hosts.map((host) => percent(host.limiter.rate)).join());
    const raised = beat.notes.some((n) => n.kind === "rate_raised") && rates[0] !== rates[1];
    beat.key = beat.bad || beat.byHand || beat.lead !== null || raised || beat.notes.some((n) => ["packet_marked", "unpause_sent", "completion_written"].includes(n.kind));
    for (const n of beat.notes) if (n.kind === "gap_seen" || n.kind === "receive_missing") complaint[n.host] = n.kind === "gap_seen" && states[beat.from].hosts[n.host].qp.complained ? complaint[n.host] : n.kind;
    beat.complaint = complaint;
    beat.first = !sending && beat.notes.some((n) => n.kind === "packet_sent" && !REPLIES.has(n.opcode));
    sending ||= beat.first;
    beat.text = tell(beat, states[beat.from], states[beat.to]);
    const why = reason(states[beat.from], states[beat.to]);
    beat.stall = why !== "";
    if (beat.text.length + why.length <= MAX_TEXT) beat.text += why;
    beat.walks = [walk(beat, states[beat.to])];
    beat.changes = changes(beat, states[beat.from], states[beat.to]);
  }
  return every || beats.length <= SHORT_RUN ? beats : together(beats, states);
}

/** Why a host that has something to send stops, or may go on again. A reader
    would otherwise see only that nothing happens. */
function reason(before, after) {
  for (const h of [0, 1]) {
    const [was, is] = [before.hosts[h].qp.waiting, after.hosts[h].qp.waiting];
    if (was === is || after.hosts[h].qp.state === "failed") continue;
    const next = (state) => state.hosts[h].sends.find((w) => w.packets_built === 0)?.id;
    if (is === "fenced") return ` The fence holds WQE ${next(after)} until the READ ends.`;
    if (was === "fenced") return ` The fence lets WQE ${next(before)} go.`;
    if (is === "replay_full") return ` The replay buffer is full, so ${name(h)} must wait.`;
  }
  return "";
}

/** What a beat does if it is one of many alike, or null if it is news. */
function routine(beat, states) {
  if (beat.setup || beat.byHand || beat.lead !== null || beat.notes.length === 0) return null;
  const only = (...kinds) => beat.notes.every((n) => kinds.includes(n.kind));
  const has = (kind) => beat.notes.some((n) => n.kind === kind);
  if (only("packet_dropped")) return "drop";
  if (has("gap_seen") && only("packet_arrived", "gap_seen", "congestion_seen") && states[beat.from].hosts[beat.place].qp.complained) return "late";
  if (beat.key || beat.waited) return null;
  if (has("packet_sent") && has("payload_read") && only("packet_sent", "payload_read", "key_accepted")) return "send";
  if (has("packet_resent") && has("payload_read") && only("packet_resent", "payload_read", "key_accepted")) return "resend";
  if (only("packet_sent") && beat.notes[0].opcode === "congestion_notification") return "notify";
  if (only("rate_raised")) return "climb";
  if (only("packet_arrived", "acknowledged") && has("acknowledged") && beat.notes[0].syndrome === "ack") return "free";
  if (!has("payload_written") || !only("packet_arrived", "payload_written", "key_accepted", "acknowledged", "congestion_seen", "packet_sent")) return null;
  const sent = beat.notes.find(isSend);
  if (!sent) return "get";
  return sent.opcode === "acknowledge" && sent.syndrome === "ack" ? "answer" : null;
}

// Packets lost to a full queue are kept apart from those that got through.
const mixes = (parts, beat) => parts.every((p) => !(p.routine === "drop" && beat.routine !== "drop" && beat.routine !== "send") && !(beat.routine === "drop" && p.routine !== "drop" && p.routine !== "send"));

/** Tells each kind of routine beat once on its own, and from then on joins
    the ones that follow each other. */
function together(beats, states) {
  const known = new Set();
  const joined = [];
  let open = false;
  // The first time a host must wait is news, and nothing is joined to it.
  let stalled = false;
  for (const beat of beats) {
    const kind = routine(beat, states);
    beat.routine = kind;
    const group = open ? joined.at(-1) : null;
    open = kind !== null && known.has(kind) && !(beat.stall && !stalled);
    stalled ||= beat.stall;
    if (kind !== null) known.add(kind);
    // Packets on either side of a long silence are not told in one breath, or
    // the waiting would go unseen.
    const silence = states[beat.to].now - states[beat.from].now > Math.max(20, states[beat.to].config.latency * 1.75);
    if (!open || !group || silence || !mixes(group.parts, beat)) {
      joined.push(beat);
      continue;
    }
    const parts = [...group.parts, beat];
    const text = tellAll(parts, states);
    if (text.length > MAX_TEXT) {
      joined.push(beat);
      continue;
    }
    const both = { ...beat, from: group.from, parts, text, notes: parts.flatMap((p) => p.notes), bad: group.bad || beat.bad, key: group.key || beat.key };
    // Each host shows the last thing it did.
    both.walks = [0, 1].map((h) => parts.findLast((p) => p.place === h)?.walks[0]).filter(Boolean);
    both.changes = changes(both, states[both.from], states[both.to]);
    joined[joined.length - 1] = both;
  }
  return joined;
}

/** One sentence for each thing done in a group, with the packets counted. */
function tellAll(parts, states) {
  const groups = new Map();
  for (const part of parts) {
    const key = `${part.place} ${part.routine === "answer" ? "get" : part.routine} ${part.notes[0].host}`;
    groups.set(key, [...(groups.get(key) ?? []), part]);
  }
  return [...groups.values()].map((list) => {
    const { routine: kind, place, to } = list.at(-1);
    const me = `Host ${HOSTS[place]}`;
    if (kind === "notify") return `${me} sends ${list.length === 1 ? "a CNP" : `${list.length} CNPs`}.`;
    if (kind === "climb") return `${me}'s rate timer runs out${list.length === 1 ? "" : ` ${list.length} times`}, and the rate is still ${percent(states[to].hosts[place].limiter.rate)}.`;
    const all = list.flatMap((p) => p.notes);
    if (kind === "free") return `${list.length === 1 ? "An ACK frees" : `${list.length} ACKs free`} ${all.filter((n) => n.kind === "acknowledged").length} of ${name(place)}'s replay entries.`;
    const psns = list.map((p) => p.notes.find((n) => ["packet_sent", "packet_resent", "packet_arrived", "packet_dropped"].includes(n.kind)).value);
    const unbroken = psns.every((psn, i) => i === 0 || psn === ((psns[i - 1] + 1) & 0xffffff));
    const which = psns.length === 1 ? `PSN ${psns[0]}` : psns.length === 2 ? `PSN ${psns[0]} and ${psns[1]}` : unbroken ? `PSN ${psns[0]} to ${psns.at(-1)}` : `${psns.length} packets`;
    const marked = list.filter((p) => p.notes.some((n) => n.kind === "congestion_seen")).length;
    const ce = marked === 0 ? "" : marked === psns.length ? (marked === 1 ? " (marked CE)" : marked === 2 ? " (both marked CE)" : " (all marked CE)") : ` (${marked} marked CE)`;
    if (kind === "drop") return `The switch has no room for ${which}.`;
    if (kind === "send") return `${me} sends ${which}.${states[to].wire.some((f) => f.frame === "pause" && f.from === 1 - place) ? " The pause has not reached it yet." : ""}`;
    if (kind === "resend") return `${me} resends ${which}.`;
    if (kind === "late") return `${me} drops ${which}: it still waits for PSN ${states[to].hosts[place].qp.expected_psn}.`;
    const wrote = all.filter((n) => n.kind === "payload_written").reduce((sum, n) => sum + n.bytes, 0);
    const acks = all.filter(isSend).length;
    return `${me} gets ${which}${ce}${acks > 0 ? "," : " and"} writes ${bytes(wrote)}${acks > 0 ? ` and sends ${acks === 1 ? "an ACK" : `${acks} ACKs`}` : ""}.`;
  }).join(" ");
}

/** Adds to every state what its boxes show of the past: the last packet each
    way, the last answer, and the bytes moved to and from memory. */
export function tally(states) {
  let now = [0, 1].map(() => ({ moved: 0, got: null, replied: null }));
  for (const state of states) {
    if (!state.byHand && state.notes.length > 0) {
      now = now.map((t) => ({ ...t }));
      for (const n of state.notes) {
        const t = now[n.host];
        if (n.kind === "payload_read" || n.kind === "payload_written") t.moved += n.bytes;
        if (n.kind === "packet_arrived") t.got = short(n);
        if (n.kind === "packet_sent" && (n.opcode === "acknowledge" || isReadData(n.opcode))) t.replied = short(n);
      }
    }
    state.tally = now;
  }
}
const short = (n) => (n.opcode === "congestion_notification" ? "CNP" : n.opcode === "acknowledge" ? `${SYNDROMES[n.syndrome][1].split(",")[0]} ${n.value}` : `PSN ${n.value}`);

const DOES = { reg: "registers memory", fill: "fills a buffer", dereg: "withdraws a registration", drop: "arranges a fault", dup: "arranges a fault", delay: "arranges a fault", wait: "waits" };
const name = (h) => `host ${HOSTS[h]}`;
const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0]);
const bytes = (n) => `${n.toLocaleString("en")} bytes`;

/** What the completions of one beat say about the work, successes first. */
function outcome(notes) {
  const written = notes.filter((n) => n.kind === "completion_written");
  const good = written.filter((n) => n.status === "success").map((n) => `WQE ${n.value} is complete`);
  const bad = written.filter((n) => n.status !== "success" && n.status !== "flushed").map((n) => `WQE ${n.value} fails: ${STATUSES[n.status]}`);
  const flushed = written.filter((n) => n.status === "flushed").length;
  const parts = [...good, ...bad];
  if (flushed > 0) parts.push(`${plural(flushed, `${bad.length > 0 ? "later " : ""}WQE`)} ${flushed === 1 ? "is" : "are"} flushed`);
  // A failure's name would run into what follows it.
  return parts.length === 0 ? "" : bad.length > 0 ? `${parts.join(". ")}.` : `${list(parts)}.`;
}

function tell(beat, before, after) {
  const { notes } = beat;
  const of = (kind) => notes.find((n) => n.kind === kind);
  if (beat.setup?.every((s) => s.startsWith("wait"))) return `The program waits ${beat.setup.map((s) => plural(Number(s.split(/\s+/)[1]), "tick")).join(", then ")} before its next line.`;
  if (beat.setup) return `The program ${list([...new Set(beat.setup.map((s) => DOES[s.split(/\s/)[0]] ?? "changes a setting"))])}.`;
  const h = notes[0].host;
  const me = `Host ${HOSTS[h]}`;
  const peer = name(1 - h);
  const Peer = `Host ${HOSTS[1 - h]}`;
  const qp = after.hosts[h].qp;
  const sent = notes.find(isSend);
  const arrived = of("packet_arrived");
  const refused = of("key_refused");
  const back = of("went_back");
  const failed = of("pair_failed");
  const ending = [failed && "The QP enters ERROR.", outcome(notes)].filter(Boolean).join(" ");
  const speed = (s) => percent(s.hosts[h].limiter.rate);
  const called = (n) => (n.opcode === "congestion_notification" ? "a CNP" : n.opcode === "acknowledge" ? `${SYNDROMES[n.syndrome][1].split(",")[0]} ${n.value}` : `PSN ${n.value}`);

  if (beat.byHand && beat.frame !== "roce") {
    const held = before.hosts[1 - h].qp.paused || before.wire.some((f) => f.frame === "pause" && f.from === h && f.id !== notes[0].flight);
    if (beat.frame === "pause") return `You lose the PFC pause on its way to ${peer}. ${Peer} goes on sending.`;
    return `You lose the PFC resume on its way to ${peer}.${held ? " Nothing else releases that port here; a real pause would run out." : ""}`;
  }
  if (beat.byHand) return `You lose ${called(of("packet_lost"))} from ${name(h)}. Neither host knows yet.`;
  if (of("work_posted")) return `${me}'s software posts a work request, WQE ${notes[0].value}, and rings the NIC's doorbell. ${qp.state === "failed" ? "The QP is in its error state, so the WQE is flushed at once." : "None of it has left the host yet."}`;
  if (of("receive_posted")) return `${me}'s software posts receive WQE ${notes[0].value}. ${qp.state === "failed" ? "The QP is in its error state, so it is flushed at once." : "One SEND, or one WRITE with immediate, will use it up."}`;
  if (of("completion_polled")) return `${me}'s software takes the CQE of WQE ${notes[0].value} from the queue: ${STATUSES[notes[0].status]}.`;
  if (of("other_dropped")) return `Other hosts send to ${name(h)} at once, more than the switch can hold. It drops ${notes.filter((n) => n.kind === "other_dropped").length} of their packets.`;
  if (of("other_queued")) return `Other hosts send ${plural(notes.length, "packet")} to ${name(h)} at once. They fill the queue that ${peer}'s packets also need.`;
  if (of("packet_dropped")) return `The switch has no room left for ${called(of("packet_dropped"))} and drops it. Nothing tells ${name(h)}.`;
  if (of("pause_sent")) return `The switch now holds ${(of("pause_sent").bytes / 1024).toFixed(1)} KB from ${name(h)}, past XOFF. It sends a PFC pause to ${name(h)}.`;
  if (of("unpause_sent")) return `${(of("unpause_sent").bytes / 1024).toFixed(1)} KB from ${name(h)} are left, down to XON. The switch tells ${name(h)} to go on.`;
  if (of("packet_marked")) return `The queue to ${peer} is past Kmin. The switch marks ${called(of("packet_marked"))} CE, and the mark travels on to ${peer}.`;
  if (of("pause_arrived")) return `The PFC pause reaches ${name(h)}. Its port holds back data, ACKs and NAKs alike: they share the paused priority. CNPs still pass.`;
  if (of("unpause_arrived")) return `${me}'s port may send at that priority again.`;
  if (of("rate_cut")) return `A CNP tells ${name(h)} that its packets met congestion. DCQCN ${speed(before) === speed(after) ? `holds its rate at the floor, ${speed(after)}` : `cuts its rate from ${speed(before)} to ${speed(after)}`}.`;
  if (of("rate_raised")) {
    const step = speed(before) === speed(after) ? `takes a step up, but is still ${speed(after)}` : `goes from ${speed(before)} to ${speed(after)}`;
    return sent ? `${me} sends ${called(sent)}${of("packet_lost") ? ", and the cable loses it" : ""}. It fills the byte counter, so the rate ${step}.` : `${me}'s rate timer runs out with no further CNP. Its rate ${step}.`;
  }
  if (of("timer_expired")) return `${me} has heard nothing about PSN ${of("timer_expired").value}${failed ? "" : ` for ${after.config.timeout} ticks`}, and its retry timer expires${failed ? ", with no retry left" : ""}. ${failed ? ending : `It goes back to that PSN. Retries left: ${qp.retries_left} of ${after.config.retries}.`}`;
  if (of("packet_lost")) return `${me} ${sent.kind === "packet_resent" ? "resends" : "sends"} ${called(sent)}, and the cable loses it. Neither host knows yet.`;

  if (arrived) {
    const psn = arrived.value;
    const gets = arrived.opcode === "congestion_notification" ? "A CNP" : called(arrived);
    if (of("packet_ignored")) return qp.state === "failed" ? `${gets} arrives, but ${name(h)}'s QP is in its error state. It ignores the packet.` : `${gets} arrives, but ${name(h)} has already settled that. It ignores the repeat.`;
    const answered = sent?.opcode === "acknowledge";
    const marked = of("congestion_seen") ? ` It carries a CE mark${sent?.opcode === "congestion_notification" ? `, so ${name(h)} sends a CNP` : ""}.` : "";
    if (of("gap_seen")) {
      if (before.hosts[h].qp.complained) return `${me} drops PSN ${psn} too. It still waits for PSN ${qp.expected_psn}, and ${beat.complaint[h] === "receive_missing" ? "its RNR NAK covers this one" : "one NAK is enough"}.${marked}`;
      return `${me} expected PSN ${qp.expected_psn} but got ${psn}. It drops the packet and ${answered ? "answers with" : "owes"} one NAK.${marked}`;
    }
    if (of("receive_missing")) return `PSN ${psn} ${arrived.opcode.startsWith("send") ? "is a SEND" : "carries an immediate"}, and ${name(h)} has no receive posted for it. ${answered ? "An RNR NAK asks" : "It owes"} ${peer} ${answered ? "to try later" : "an RNR NAK"}.${marked}`;
    if (of("duplicate_seen")) return arrived.opcode === "read_request" ? `${me} has answered PSN ${psn} before. A READ can be repeated, so it will answer again.${marked}` : `${me} already has PSN ${psn}. It writes nothing and ${answered ? "repeats" : "will repeat"} its ACK.${marked}`;
    if (refused) return `${me} refuses ${refused.use.startsWith("remote") ? "rkey" : "lkey"} ${hex(refused.value)}: ${VIOLATIONS[refused.violation]}. ${sent?.opcode === "acknowledge" ? "It answers with a NAK. " : ""}${ending}`;
    if (arrived.opcode === "acknowledge") {
      const ack = arrived.syndrome === "ack";
      const freed = notes.filter((n) => n.kind === "acknowledged").length;
      // An answer that overtakes READ data proves that the data was lost.
      const overtaken = back && (ack || back.value !== psn);
      if (overtaken) return `${gets} arrives before the READ data from PSN ${back.value}, so ${name(h)} takes that data for lost. It will ask again.`;
      if (ack) {
        const frees = `The ACK for PSN ${psn} frees ${freed === 0 ? "nothing" : plural(freed, "replay entry").replace("entrys", "entries")}.`;
        if (of("completion_lost")) return `${frees} The completion queue is full, so the CQE of WQE ${of("completion_lost").value} is lost. ${failed ? "The QP enters ERROR." : ""}`.trim();
        if (failed) return `${frees} ${ending}`;
        if (freed === 0) return `${frees} READ data from PSN ${qp.oldest_unacked} is still missing.`;
        const done = outcome(notes);
        return done ? `${frees} ${done.slice(0, -1)}, so ${name(h)} writes a completion (CQE).` : frees;
      }
      const naked = SYNDROMES[arrived.syndrome][1];
      if (failed) return `${naked}: ${arrived.syndrome === "receiver_not_ready" || arrived.syndrome === "sequence_error" ? "no retry is left" : "a retry cannot cure this"}. ${ending}`;
      if (!back) return `${naked}, PSN ${psn}. ${me} is already resending, so nothing changes.`;
      if (arrived.syndrome === "receiver_not_ready") return `${Peer} had no receive posted, and its NAK also says how long to wait. ${me} holds off until tick ${qp.wait_until}, then resends from PSN ${back.value}.`;
      return `The NAK tells ${name(h)} that everything before PSN ${back.value} arrived. It will resend from there.`;
    }
    if (isReadData(arrived.opcode)) {
      if (of("completion_lost")) return `READ data with PSN ${psn} ${of("payload_written") ? "is written" : "also acknowledges older work"}, but the completion queue is full. The CQE of WQE ${of("completion_lost").value} is lost. ${failed ? "The QP enters ERROR." : ""}`.trim();
      if (back) return `READ data with PSN ${psn} arrives, but ${back.value} is missing. ${me} will ask again from there.`;
      if (failed) return `READ data with PSN ${psn} arrives, but earlier data is missing and no retry is left. ${ending}`;
      if (qp.oldest_unacked !== ((psn + 1) & 0xffffff)) return `READ data with PSN ${psn} arrives, but ${name(h)} still waits for PSN ${qp.oldest_unacked}. It drops this.`;
    }
    if (arrived.opcode === "read_request") return `The READ request arrives. ${me} checks the rkey, and its NIC starts answering without any software.${marked}`;
    if (of("completion_lost")) return `${me} finishes a message, but its completion queue is full and the CQE is lost. ${ending}`;
    if (failed) return `${me} cannot carry out PSN ${psn}. ${sent?.syndrome ? `It answers with a ${SYNDROMES[sent.syndrome][1]}. ` : ""}${ending}`;
    const wrote = of("payload_written");
    const done = of("completion_written");
    const ends = isReadData(arrived.opcode) ? (done ? ` ${outcome(notes)}` : "") : `${done ? ` Receive WQE ${done.value} is complete.` : ""}${sent?.opcode === "acknowledge" ? " It sends an ACK." : ""}`;
    return `${me} gets PSN ${psn}, the one it expected${of("receive_taken") ? `, and takes receive WQE ${of("receive_taken").value}` : ""}.${wrote ? ` It writes ${bytes(wrote.bytes)}.` : ""}${marked}${ends}`;
  }

  if (refused?.use === "remote_read") return `${me} can no longer use rkey ${hex(refused.value)} to answer the READ: ${VIOLATIONS[refused.violation]}. ${failed ? `It owes a NAK. ${ending}` : "A repeated READ is dropped without a NAK."}`;
  if (refused) return `${me} refuses its own lkey ${hex(refused.value)}: ${VIOLATIONS[refused.violation]}. ${ending || "Older work has to finish before this WQE fails."}`;
  if (failed || of("completion_written")) return ending;
  if (sent) {
    const start = beat.waited ? "The back-off is over. " : "";
    if (sent.opcode === "congestion_notification") return `${me} owes a CNP for the CE marks it has seen, and may now send one.`;
    if (sent.opcode === "acknowledge") return `${me} answers: ${SYNDROMES[sent.syndrome][1]}, PSN ${sent.value}.`;
    if (sent.opcode === "read_request") return sent.kind === "packet_resent" ? `${start}${me} asks again${before.hosts[h].replay.some((e) => e.psn === sent.value) ? "" : ", only"} for the data from PSN ${sent.value} on.` : `${me} sends one READ request. It carries no data, only the address, the rkey and the length.`;
    if (isReadData(sent.opcode)) return `${me}'s NIC reads ${bytes(sent.bytes)} and answers with PSN ${sent.value}.`;
    if (sent.kind === "packet_resent") return `${start}${me} resends PSN ${sent.value} with ${bytes(sent.bytes)} from the same place in memory.`;
    if (beat.first) return `${me} sends its first packet: sequence number (PSN) ${sent.value}, ${bytes(sent.bytes)}. A replay entry remembers it until an ACK comes.`;
    return `${me} sends PSN ${sent.value} with ${bytes(sent.bytes)}.`;
  }
  return notes.slice(0, 2).map(noteText).join(" ");
}

/** The blocks a beat passes through, in causal order. Each stage is a run of
    connected blocks, and "peak" is the one block to look at. */
function walk(beat, after) {
  const { notes } = beat;
  const stages = [];
  if (notes.length === 0 || beat.byHand || beat.place === "switch") return { host: 0, stages, peak: null, faults: new Set() };
  const has = (kind) => notes.some((n) => n.kind === kind);
  const h = notes[0].host;
  const sent = notes.find(isSend);
  const arrived = notes.find((n) => n.kind === "packet_arrived");
  const faults = new Set();
  let peak = null;
  if (has("work_posted")) stages.push(["sq"]);
  if (has("receive_posted")) stages.push(["rq"]);
  if (arrived) {
    const opcode = arrived.opcode;
    if (opcode === "congestion_notification") stages.push(["parse", "limiter"]);
    else if (opcode === "acknowledge" || isReadData(opcode)) stages.push(["parse", "replay"]);
    else stages.push(["parse", "psn"]);
    if (opcode === "congestion_notification") peak = "limiter";
    else if (opcode === "acknowledge" || has("went_back")) peak = "replay";
    else if (has("duplicate_seen") || has("gap_seen") || has("packet_ignored")) peak = "psn";
    if (has("receive_taken") || has("receive_missing")) stages.push(["rq"]);
    const keyed = has("key_accepted") || has("key_refused");
    const writes = has("payload_written") ? ["dma", "memory"] : [];
    // READ data is checked against what the requester is waiting for.
    if (keyed) stages.push([isReadData(opcode) ? "replay" : "psn", "keys", ...writes]);
    if (writes.length > 0) peak = "memory";
    else if (keyed) peak = "keys";
  }
  if (has("timer_expired")) stages.push([(peak = "replay")]);
  if (!arrived && sent) {
    const limited = after.hosts[h].limiter.phase !== "unlimited" && !REPLIES.has(sent.opcode);
    if (has("work_fetched")) stages.push(limited ? ["sq", "fetch", "limiter"] : ["sq", "fetch"]);
    else if (limited) stages.push(["limiter"]);
    if (sent.opcode === "congestion_notification") stages.push(["cnp", "build"]);
    else if (sent.opcode === "acknowledge") stages.push(["respond", "build"]);
    else {
      const data = has("payload_read") ? ["memory", "dma"] : [];
      const own = isReadData(sent.opcode) ? [] : ["replay"];
      if (own.length === 0) stages.push(["respond"]);
      if (has("key_accepted")) stages.push(["keys", "dma"]);
      stages.push([...data, "build", ...own]);
    }
    peak = "build";
  }
  if (!arrived && has("key_refused")) stages.push([notes.some((n) => n.use === "remote_read") ? "respond" : "fetch", "keys"]);
  if (has("rate_raised")) stages.push([(peak = "limiter")]);
  if (has("pause_arrived") || has("unpause_arrived")) stages.push([(peak = "build")]);
  if (has("pair_failed")) stages.push(["context"]);
  if (has("completion_written") || has("completion_lost")) {
    stages.push([arrived && !["acknowledge", "congestion_notification"].includes(arrived.opcode) && !isReadData(arrived.opcode) ? "psn" : "replay", "cqe", "cq"]);
    peak = "cq";
  }
  if (arrived && sent) stages.push(sent.opcode === "congestion_notification" ? ["parse", "cnp", "build"] : ["psn", "respond", "build"]);
  if (sent?.opcode === "congestion_notification") peak = "cnp";
  if (has("completion_polled")) stages.push([(peak = "cq")]);

  const broken = { gap_seen: "psn", packet_ignored: "psn", key_refused: "keys", receive_missing: "rq", timer_expired: "replay", pair_failed: "context", completion_lost: "cq", pause_arrived: "build", rate_cut: "limiter" };
  for (const n of notes) if (broken[n.kind] && n.kind !== "packet_ignored") faults.add(broken[n.kind]);
  const firstFault = notes.map((n) => broken[n.kind]).find((id) => faults.has(id));
  if (notes.some((n) => n.kind === "completion_written" && n.status !== "success")) faults.add("cq");
  return { host: h, stages, peak: firstFault ?? peak ?? stages.at(-1)?.at(-1) ?? null, faults };
}

// What counts as a change of each structure. Totals and running counters are
// left out: they move on every beat and say nothing about the structure.
const SIGNATURES = {
  WQE: (host) => [host.sends.map((w) => [w.id, w.packets_built > 0]), host.receives.map((w) => w.id)],
  CQE: (host) => [host.completions.map((c) => c.index), host.completions_lost],
  MR: (host) => host.regions,
  PSN: ({ qp, replay }) => [replay.map((e) => [e.psn, e.waiting_to_resend]), qp.expected_psn, qp.complained, qp.retries_left, qp.receiver_retries_left, qp.wait_until !== null, qp.state],
  DCQCN: ({ limiter, qp, counters }) => [limiter.rate, limiter.phase, limiter.cuts, qp.notify, counters.notifications_sent],
};
const FAULTS = {
  key_refused: "MR", gap_seen: "PSN", timer_expired: "PSN", pair_failed: "PSN", receive_missing: "WQE", completion_lost: "CQE", rate_cut: "DCQCN",
  pause_sent: "Switch", packet_dropped: "Switch", other_dropped: "Switch", pause_arrived: "Switch", packet_lost: "Packet",
};

/** For each structure, how it changed at each host: "changed" or "fault". */
function changes(beat, before, after) {
  const found = {};
  const mark = (name, place, how) => { (found[name] ??= {})[place] = how; };
  for (const [name, signature] of Object.entries(SIGNATURES))
    for (const h of [0, 1]) if (JSON.stringify(signature(before.hosts[h])) !== JSON.stringify(signature(after.hosts[h]))) mark(name, h, "changed");
  const { marking } = after.config;
  const level = (port) => (port.bytes < marking.low ? 0 : port.bytes <= marking.high ? 1 : 2);
  const queue = (port) => JSON.stringify([port.marked > 0, port.dropped, port.pausing, marking.enabled && level(port)]);
  // A queue is named for the host it leads to.
  for (const h of [0, 1]) if (queue(before.ports[h]) !== queue(after.ports[h])) mark("Switch", h, "changed");
  for (const n of beat.notes) {
    if (n.kind === "payload_written") mark("Memory", n.host, "changed");
    if (n.kind === "completion_written" && n.status !== "success") mark("CQE", n.host, "fault");
    if (FAULTS[n.kind]) mark(FAULTS[n.kind], FAULTS[n.kind] === "Switch" && n.kind !== "other_dropped" ? 1 - n.host : n.host, "fault");
  }
  return found;
}

/** What each block shows when a beat touches it: text around one number, so
    that the number can be shown going from one value to the next. */
export const BLOCK_VALUES = {
  sq: (s, h) => ["", s.hosts[h].sends.length, "posted"],
  rq: (s, h) => ["", s.hosts[h].receives.length, "posted"],
  cq: (s, h) => ["", s.hosts[h].completions.length, `of ${s.config.completions}`],
  memory: (s, h, find) => ["", "", find("payload_written", "payload_read") ? `at ${hex(find("payload_written", "payload_read").value)}` : ""],
  fetch: (s, h, find) => ["", "", find("work_fetched") ? `WQE ${find("work_fetched").value}` : ""],
  limiter: (s, h) => ["", percent(s.hosts[h].limiter.rate), ""],
  build: (s, h, find) => {
    if (find("pause_arrived")) return ["", "", "paused"];
    if (find("unpause_arrived")) return ["", "", "may send"];
    const p = find("packet_sent", "packet_resent");
    if (p.opcode === "congestion_notification") return ["", "", "CNP"];
    return ["", "", p.opcode === "acknowledge" ? `${SYNDROMES[p.syndrome][1].split(",")[0]} ${p.value}` : `PSN ${p.value}`];
  },
  keys: (s, h, find) => ["", "", find("key_refused") ? "refused" : "key valid"],
  dma: (s, h, find) => ["", "", `${find("payload_written", "payload_read").bytes} B`],
  replay: (s, h) => ["", s.hosts[h].replay.length, `of ${s.config.replay}`],
  psn: (s, h) => ["expects", s.hosts[h].qp.expected_psn, ""],
  parse: (s, h, find) => ["", "", find("packet_arrived").opcode === "congestion_notification" ? "CNP" : `PSN ${find("packet_arrived").value}`],
  cqe: (s, h, find) => ["", "", find("completion_written", "completion_lost") ? `WQE ${find("completion_written", "completion_lost").value}` : ""],
  context: (s, h) => ["", "", s.hosts[h].qp.state === "failed" ? "ERROR" : "RTS"],
  respond: (s, h, find) => {
    const p = find("packet_sent");
    if (!p) return ["", "", "READ"];
    return ["", "", p.opcode === "acknowledge" ? SYNDROMES[p.syndrome][1].split(",")[0] : OPCODES[p.opcode][1].replace(" Response", "")];
  },
  cnp: (s, h) => ["", s.hosts[h].counters.notifications_sent, "sent"],
};

const filling = (n, of) => Math.min(1, n / of);
/** The request that packets are being built from, or the last one. */
const current = (host) => host.sends.find((w) => w.packets_built < w.packets) ?? host.sends.at(-1);

/** What each block shows between the beats that touch it, and how full it is
    when that has a meaning. */
export const BLOCK_RESTS = {
  sq: (s, h) => [`${s.hosts[h].sends.length} posted`],
  rq: (s, h) => [`${s.hosts[h].receives.length} posted`],
  cq: (s, h) => [`${s.hosts[h].completions.length} of ${s.config.completions}`, filling(s.hosts[h].completions.length, s.config.completions)],
  memory: (s, h) => [`${size(s.hosts[h].regions.reduce((sum, r) => sum + r.len, 0))} in use`],
  fetch: (s, h) => {
    const w = current(s.hosts[h]);
    if (!w) return ["idle"];
    return w.operation === "read" ? [`WQE ${w.id}, READ`] : [`WQE ${w.id}, ${w.packets_built}/${w.packets}`, filling(w.packets_built, w.packets)];
  },
  limiter: (s, h) => [percent(s.hosts[h].limiter.rate), s.hosts[h].limiter.rate / 65536],
  build: (s, h) => [s.hosts[h].qp.paused ? "paused" : `next ${s.hosts[h].qp.send_psn}`],
  keys: (s, h) => [plural(s.hosts[h].regions.filter((r) => r.valid).length, "key")],
  dma: (s, h) => [`${kilobytes(s.tally[h].moved)}`],
  replay: (s, h) => [`${s.hosts[h].replay.length} of ${s.config.replay}`, filling(s.hosts[h].replay.length, s.config.replay)],
  cqe: (s, h) => [`${s.hosts[h].qp.completions_written} written`],
  psn: (s, h) => [`expects ${s.hosts[h].qp.expected_psn}`],
  parse: (s, h) => [s.tally[h].got ?? "nothing yet"],
  context: (s, h) => [s.hosts[h].qp.state === "failed" ? "ERROR" : "RTS"],
  respond: (s, h) => [s.tally[h].replied ?? "nothing yet"],
  cnp: (s, h) => [`${s.hosts[h].counters.notifications_sent} sent`],
};

/** Packets lost on a cable that no later packet has yet made good. */
export function missing(beats, count, states) {
  const lost = new Map();
  for (const beat of beats.slice(0, count)) {
    for (const n of beat.notes) {
      const kind = REPLIES.has(n.opcode) ? n.opcode : isReadData(n.opcode ?? "") ? "read data" : "data";
      if (n.kind === "packet_lost") {
        const flight = states[beat.from].wire.find((f) => f.id === n.flight);
        if (beat.byHand && beat.frame !== "roce") {
          lost.set(`${n.host} pfc`, { from: n.host, kind: beat.frame === "pause" ? "XOFF" : "XON", hop: "to_host" });
          continue;
        }
        lost.set(`${n.host} ${kind} ${n.value}`, { from: n.host, kind, psn: n.value, hop: flight?.hop ?? "to_switch" });
      }
      // The next PFC frame settles what the port may do.
      if (n.kind === "pause_arrived" || n.kind === "unpause_arrived") lost.delete(`${1 - n.host} pfc`);
      if (n.kind !== "packet_arrived") continue;
      for (const [key, was] of lost) {
        if (was.from === n.host || was.kind !== kind) continue;
        // A later acknowledgement covers an earlier one, and any CNP another.
        if (kind.endsWith("data") ? was.psn === n.value : kind === "congestion_notification" || n.value >= was.psn) lost.delete(key);
      }
    }
  }
  return [...lost.values()];
}
