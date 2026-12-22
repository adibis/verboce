// SPDX-License-Identifier: MIT

// The statements a program is made of, as the guide lists them, and where a
// new one belongs. A test holds this list against the parser's.

// "add" is the line the guide adds. "low" and "high" bound the first number,
// and "initial" names the configuration field that holds the default.
export const STATEMENTS = [
  ["Memory", "Register a region before any work names it. Its name starts with its host.", [
    { form: "reg a.src N", add: "reg a.src 4096", says: "Register N bytes on host a. Only a's own work may use them.", low: 1, high: 65536 },
    { form: "reg b.dst N write", add: "reg b.dst 4096 write", says: "The same, and let the peer WRITE there." },
    { form: "reg b.src N read", add: "reg b.src 4096 read", says: "The same, and let the peer READ it. A region may have both words." },
    { form: "reg a.src N readonly", add: "reg a.src 4096 readonly", says: "Not even its own host's NIC may write there." },
    { form: "reg b.dst N write pd 2", add: "reg b.dst 4096 write pd 2", says: "Register in another protection domain, 1 to 9. The connection is in 1, so any other is refused." },
    { form: "fill a.src count", add: "fill a.src count", says: "Set the bytes to 0, 1, 2 and so on. A number instead of count sets them all to it." },
    { form: "dereg b.dst", add: "dereg b.dst", says: "Withdraw the registration. Its key stops working." },
  ]],
  ["Work", "The local region comes first. Without a length, the whole local region is meant.", [
    { form: "write a.src b.dst [N]", add: "write a.src b.dst", says: "RDMA WRITE from a to b. Host b's software is not told." },
    { form: "write_imm a.src b.dst N [V]", add: "write_imm a.src b.dst 64 7", says: "The same, and hand b the value V in a receive completion. Uses up one recv." },
    { form: "read a.dst b.src [N]", add: "read a.dst b.src", says: "RDMA READ from b into a." },
    { form: "send a.src [N]", add: "send a.src", says: "SEND into the receive that b posted first." },
    { form: "recv b.inbox [N]", add: "recv b.inbox", says: "Post a receive on b." },
    { form: "… unsignaled", add: "write a.src b.dst unsignaled", says: "At the end of any work but recv: no completion unless it fails." },
    { form: "… fence", add: "write a.src b.dst fence", says: "At the end of any work but recv: wait until every earlier READ is done." },
    { form: "poll a [N]", add: "poll a", says: "Wait for N completions on a and take them.", low: 1, high: 64, host: true },
    { form: "wait N", add: "wait 50", says: "Let N ticks pass.", low: 1, high: 100000 },
  ]],
  ["Faults and other traffic", "Each counts the packets that host sends from that line on, ACKs included. To lose one by hand, click it on the cable.", [
    { form: "drop a [N]", add: "drop a 2", says: "Lose the Nth packet a sends. Without N, the next one.", low: 1, high: 10000, host: true },
    { form: "dup a [N]", add: "dup a 2", says: "Deliver the Nth packet twice.", low: 1, high: 10000, host: true },
    { form: "delay a N T", add: "delay a 2 50", says: "Hold the Nth packet back for T more ticks, up to 100000." },
    { form: "burst b N", add: "burst b 12", says: "Other hosts send b N packets at once and fill the switch's queue. PFC does not pause those hosts.", low: 1, high: 256, host: true },
  ]],
  ["Settings: congestion", "Settings go above everything else.", [
    { form: "slow b N", add: "slow b 4", says: "Make the switch's port to b N times slower than a host's own. This is what builds a queue.", low: 1, high: 64, initial: (c) => c.slowdown[1], host: true },
    { form: "buffer N", add: "buffer 16k", says: "Bytes the switch holds for each host before it drops.", low: 256, high: 1048576, initial: (c) => c.buffer },
    { form: "pfc XOFF XON", add: "pfc 8k 4k", says: "Pause a host once XOFF bytes of its packets are queued, and let it go at XON.", initial: (c) => [c.pausing.stop, c.pausing.go] },
    { form: "pfc off", add: "pfc off", says: "Pause nobody." },
    { form: "ecn Kmin Kmax [P]", add: "ecn 4k 12k 50", says: "Mark no packet up to Kmin, every packet above Kmax, and between them a share that rises to P percent.", initial: (c) => [c.marking.low, c.marking.high, c.marking.percent] },
    { form: "ecn off", add: "ecn off", says: "Mark nothing." },
    { form: "dcqcn on|off", add: "dcqcn off", says: "Whether marks are answered with CNPs, which cut the sender's rate.", initial: (c) => (c.congestion.enabled ? "on" : "off") },
    { form: "cnp N", add: "cnp 100", says: "Least ticks between two CNPs.", low: 1, high: 100000, initial: (c) => c.congestion.notify_interval },
    { form: "rate_timer N", add: "rate_timer 100", says: "Ticks between steps of rate recovery.", low: 1, high: 100000, initial: (c) => c.congestion.period },
    { form: "rate_bytes N", add: "rate_bytes 8k", says: "Bytes between steps of rate recovery.", low: 1, high: 1048576, initial: (c) => c.congestion.bytes },
  ]],
  ["Settings: reliability and sizes", "Settings go above everything else.", [
    { form: "mtu N", add: "mtu 512", says: "Largest payload of one packet: 256, 512, 1024, 2048 or 4096.", low: 256, high: 4096, initial: (c) => c.mtu },
    { form: "latency N", add: "latency 50", says: "Ticks a packet spends on each cable. It crosses two.", low: 1, high: 5000, initial: (c) => c.latency },
    { form: "replay N", add: "replay 4", says: "Packets a host may have unacknowledged.", low: 2, high: 32, initial: (c) => c.replay },
    { form: "timeout N", add: "timeout 200", says: "Ticks of silence before a resend.", low: 1, high: 100000, initial: () => "above one round trip" },
    { form: "retry N", add: "retry 1", says: "Resends allowed without progress.", low: 0, high: 7, initial: (c) => c.retries },
    { form: "rnr_retry N", add: "rnr_retry 1", says: "Resends allowed when no receive is posted. 7 is no limit.", low: 0, high: 7, initial: (c) => c.rnr_retries },
    { form: "rnr_delay N", add: "rnr_delay 200", says: "Ticks to wait before such a resend.", low: 1, high: 10000, initial: (c) => c.rnr_delay },
    { form: "cq N", add: "cq 1", says: "Entries in each completion queue.", low: 1, high: 32, initial: (c) => c.completions },
    { form: "psn N", add: "psn 0xFFFFFE", says: "First packet sequence number. Near 0xFFFFFF it soon wraps.", low: 0, high: 0xffffff, initial: (c) => c.first_psn },
  ]],
];

export const WRITING = "One statement a line. # starts a comment. A number may be hexadecimal after 0x or end in k for 1024, and a.src+1024 is a place inside a region. A length may run past the end of its region, so that you can see it refused.";

const SETTINGS = new Set(STATEMENTS.filter(([name]) => name.startsWith("Settings")).flatMap(([, , list]) => list.map((s) => s.add.split(" ")[0])));
// The order of a program: each statement goes after the last of its own rank
// or a lower one.
const RANKS = { reg: 1, fill: 2, recv: 3, drop: 4, dup: 4, delay: 4, burst: 4, write: 5, write_imm: 5, read: 5, send: 5, poll: 6, wait: 6, dereg: 6 };
const RIGHTS = { write: "write", write_imm: "write", read: "read" };
const words = (line) => line.split("#")[0].trim().split(/[\s,]+/).filter(Boolean);
const rank = (verb) => (SETTINGS.has(verb) ? 0 : RANKS[verb]);

function insert(lines, statement) {
  const [verb, first] = words(statement);
  const own = rank(verb);
  // A setting given twice would leave a reader guessing which one counts.
  const given = own === 0 ? lines.findIndex((line) => words(line)[0] === verb && (verb !== "slow" || words(line)[1] === first)) : -1;
  if (given >= 0) {
    lines[given] = statement;
    return given;
  }
  const after = lines.findLastIndex((line) => words(line).length > 0 && rank(words(line)[0]) <= own);
  const before = lines.findIndex((line) => words(line).length > 0);
  const at = after >= 0 ? after + 1 : before >= 0 ? before : lines.length;
  lines.splice(at, 0, statement);
  return at;
}

/** Adds a statement where it belongs, with the names this program uses, and
    the regions it needs if there are none. Returns the new text and the index
    of the added line. */
const KNOWN = new Set(STATEMENTS.flatMap(([, , list]) => list.map((s) => words(s.form)[0])));

/** The kinds of statement a program uses, sorted: only words the language
    knows, so whatever else a reader types never leaves the page. */
export function verbs(source) {
  return [...new Set(source.split("\n").map((line) => words(line)[0]).filter((verb) => KNOWN.has(verb)))].sort();
}

export function addStatement(source, statement) {
  const lines = source.trim() === "" ? [] : source.split("\n");
  const regions = lines.map(words).filter(([verb]) => verb === "reg").map(([, name, , ...rights]) => ({ name, rights }));
  const parts = statement.split(" ");
  const verb = parts[0];
  const needed = [];
  if (verb === "reg") {
    const base = parts[1];
    for (let n = 2; regions.some((r) => r.name === parts[1]); n++) parts[1] = base + n;
  } else parts.forEach((part, i) => {
    if (!/^[ab]\./.test(part)) return;
    const right = i === 2 ? RIGHTS[verb] : undefined;
    const own = regions.filter((r) => r.name?.[0] === part[0]);
    // What receives data must not be read-only.
    const fits = own.find((r) => (right ? r.rights.includes(right) : !r.rights.includes("readonly")));
    if (fits) parts[i] = fits.name;
    else {
      let name = part;
      for (let n = 2; own.some((r) => r.name === name); n++) name = part + n;
      parts[i] = name;
      needed.push(`reg ${name} 4096${right ? ` ${right}` : ""}`);
    }
  });
  for (const line of needed) insert(lines, line);
  const line = insert(lines, parts.join(" "));
  return { text: lines.join("\n"), line };
}

/** Makes one of the changes suggested beside an example: "lines" maps a line,
    however it is spaced, to what takes its place, and "add" is a statement. */
export function change(source, { lines = {}, add }) {
  const plain = (line) => words(line).join(" ");
  const left = new Map(Object.entries(lines));
  const text = source.trimEnd().split("\n").flatMap((line) => {
    if (!left.has(plain(line))) return [line];
    const to = left.get(plain(line));
    left.delete(plain(line));
    return to === null ? [] : to.split("\n");
  }).join("\n");
  if (left.size > 0) throw new Error(`the program has no line ${[...left.keys()].join(", ")}`);
  return add ? addStatement(text, add).text : text;
}
