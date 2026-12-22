// SPDX-License-Identifier: MIT

// The simulator's page. It runs a program once, keeps every state, and lets
// the reader walk through it in beats. It decides nothing about the hardware:
// if a fact is missing here, the module should report it.

import { el, refill } from "./elements.js";
import { Engine } from "./engine.js";
import { guide } from "./guide.js";
import { addStatement, change, verbs } from "./language.js";
import { PANELS, results } from "./panels.js";
import { Stage } from "./stage.js";
import { beatsOf, missing, tally } from "./story.js";
import { HOSTS, isBad } from "./words.js";

const TEMPOS = { Slow: 1.8, Normal: 1, Fast: 0.4 };
const HOLD_MS = 800;
// A changed program is counted once the reader has paused this long, so
// that typing one line is not a dozen programs; and no more than so many
// a visit.
const SETTLE_MS = 2000;
const MOST_PROGRAMS = 20;
// Steps closer together than this come from a reader in a hurry.
const HURRY_MS = 1500;
// Between a block turning solid and the packet it made leaving the port.
const STAGE_PAUSE = 250;
// Which panel to open when a beat changes several: the rarer news first.
const FIRST = ["CQE", "MR", "Switch", "DCQCN", "PSN", "WQE", "Memory", "Packet"];
const names = Object.keys(PANELS);
const title = (name) => PANELS[name].name ?? name;

/**
 * Puts the simulator in an element.
 * @param base address its files are served from, ending in a slash
 * @param start the example to open, or else the first
 * @param onChoose called with a file chosen from the menu, in place of opening it here
 * @param links further reading for that example, as { title, href }
 * @param home address of a page that lists the examples
 * @param onEvent called with a name and details when a reader does something
 *   worth counting, for the page to pass to its analytics; the simulator
 *   itself sends nothing anywhere
 */
export async function mount(root, { base, start, onChoose, links = [], home, onEvent }) {
  const [engine, groups] = await Promise.all([Engine.open(new URL("verboce.wasm", base)), fetch(new URL("examples/examples.json", base)).then((r) => r.json())]);
  const examples = new Map(groups.flatMap((group) => group.examples).map((example) => [example.file, example]));
  start ??= [...examples.keys()][0];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const narrow = matchMedia("(max-width: 899px)");
  let states = [];
  let beats = [];
  let losses = [];
  let at = 0;
  let running = false;
  let faultsSeen = new Set();
  let tempo = TEMPOS.Normal;
  let everything = false;
  let every = false;
  let note = null;
  // The example as it was written, to compare a changed one with.
  let original = null;
  let panel = "About";
  let host = 0;
  let pinned = false;
  let chosen = null;
  let page;
  let header;
  let place = 0;
  // Raised whenever another picture takes over, so that an animation still
  // running for the old one knows to give up.
  let generation = 0;
  // Only the newest run may go on, or a paused one would come back to life.
  let runs = 0;
  let playing = false;
  let hurried = false;
  let stepped = 0;
  // What to count. Most things count once per example a visit, so that a
  // reader stepping back and forth is one reader; key says what once means.
  const told = new Set();
  let changedBy = "edit";
  let settling;
  const programs = new Set();
  const tell = (name, details = {}, key = name) => {
    const example = note?.file ?? null;
    const once = key && `${key} ${example}`;
    if (!onEvent || (once && told.has(once))) return;
    if (once) told.add(once);
    try { onEvent(name, { example, ...details }); } catch { /* the page's own fault, not the run's */ }
  };
  /** A changed program that ran, by what it used and how it ended; never its text. */
  const tellProgram = () => {
    const text = editor.value;
    if (text === original.source || programs.has(text) || programs.size >= MOST_PROGRAMS) return;
    programs.add(text);
    const lines = text.split("\n").filter((line) => line.split("#")[0].trim()).length;
    tell("vb_custom_run", { status: states.at(-1)?.status ?? "invalid", statements: verbs(text).join(","), lines, how: changedBy }, null);
  };

  // A button that cannot act stays focusable, so that a reader who reaches the
  // end by keyboard can still go back.
  const off = (button, yes) => button.setAttribute("aria-disabled", String(yes));
  const move = (act) => (e) => { if (e.currentTarget.getAttribute("aria-disabled") !== "true") act(); };
  const button = (text, hint, onclick, className) => el("button", { type: "button", title: hint, onclick, class: className }, text);
  const chooser = el("select", { "aria-label": "Example program", onchange: () => {
    if (!onChoose) return choose(chooser.value);
    const file = chooser.value;
    chooser.value = start;
    onChoose(file);
  } },
    groups.map((group) => el("optgroup", { label: group.name }, group.examples.map((example) => el("option", { value: example.file }, example.title)))));
  const backButton = button("Back", "One step back (left arrow)", move(() => { stop(); go(at - 1); }));
  const stepButton = button("Step", "One step forward (right arrow)", move(() => { tell("vb_play", { how: "step" }); step(at + 1); }), "rs-strong");
  const jumpButton = button("Jump", "On to the next fault, mark, rate change or completion", move(() => { tell("vb_play", { how: "jump" }); step(next() + 1); }));
  const runButton = button("Run", "Play the steps, stopping at each new kind of fault", move(() => (running ? stop() : (tell("vb_play", { how: "run" }), run()))));
  const marks = el("div", { class: "rs-marks", "aria-hidden": "true" });
  const slider = el("input", { type: "range", min: 0, step: 1, "aria-label": "Position in the run", oninput: () => { tell("vb_play", { how: "slider" }); const to = Number(slider.value); stop(); go(to); } });
  const count = el("output", { class: "rs-count" });
  const help = guide(engine.record("", [])[0].config, add);
  const ask = (tab) => { stop(); more.open = false; tell("vb_guide", { tab }, `guide ${tab}`); help.open(tab); };
  const guideButton = button("Guide", "How to use this, every statement, and what the picture means (question mark)", () => ask("start"));
  const toggle = (name, change) => el("label", {}, name, el("input", { type: "checkbox", onchange: (e) => { stop(); change(e.target.checked); } }));
  const more = el("details", { class: "rs-more" }, el("summary", { title: "Speed, and how much to show" }, "View"), el("div", {},
    el("label", {}, "Speed", el("select", { onchange: (e) => { tempo = TEMPOS[e.target.value]; } }, Object.keys(TEMPOS).map((name) => el("option", { selected: name === "Normal" }, name)))),
    toggle("Show every block", (yes) => { everything = yes; stage.open(states, beats, everything); go(at); }),
    toggle("A step for every packet", (yes) => { every = yes; rerun(states[beats[at - 1]?.to ?? 0]); })));

  const caption = el("p", { class: "rs-caption", "aria-live": "polite" });
  const stage = new Stage({
    onPacket: (id) => { stop(); chosen = stage.chosen = id; pin("Packet"); go(at); },
    onBlock: (name, h) => pin(name, h),
  });
  const editor = el("textarea", { class: "rs-editor", spellcheck: "false", autocapitalize: "off", autocomplete: "off", wrap: "off", "aria-label": "Program", oninput: () => edited() });
  const marker = el("div", { class: "rs-marker", "aria-hidden": "true" });
  const gutter = el("div", { class: "rs-gutter", "aria-hidden": "true" });
  const problem = el("p", { class: "rs-problem", role: "status" });
  const tabs = names.map((name) => el("button", { type: "button", onclick: () => (pinned && panel === name ? unpin() : pin(name)) }, title(name), el("span", { class: "rs-tags", "aria-hidden": "true" })));
  const hostTabs = HOSTS.map((name, h) => button(`Host ${name}`, null, () => pin(panel, h)));
  const hostChoice = el("span", { class: "rs-hosts", role: "group", "aria-label": "Host" }, hostTabs);
  const unpinButton = button("Pinned ×", "Follow the steps again", () => unpin(), "rs-unpin");
  const body = el("div", { class: "rs-body" });
  const places = [[0, "Host a"], ["switch", "Switch"], [1, "Host b"]].map(([id, name]) => [id, button(name, null, () => { place = id; look(); })]);

  root.classList.add("rs");
  root.replaceChildren(
    el("div", { class: "rs-bar" }, home ? el("a", { class: "rs-home", href: home }, "All examples") : null, chooser, el("div", { class: "rs-moves" }, backButton, stepButton, jumpButton, runButton), el("div", { class: "rs-time" }, marks, slider), count, guideButton, more),
    el("div", { class: "rs-says" }, caption),
    el("div", { class: "rs-drawing" }, el("div", { class: "rs-places", role: "group", "aria-label": "Place" }, places.map(([, b]) => b)), stage.strip, stage.root),
    el("div", { class: "rs-program" }, el("div", { class: "rs-program-head" }, el("h4", {}, "Program"), button("Add a line", "Choose from every statement and setting", () => ask("statements"))), el("div", { class: "rs-code" }, gutter, el("div", { class: "rs-text" }, marker, editor)), problem),
    el("div", { class: "rs-state" }, el("div", { class: "rs-tabs" }, el("span", { role: "group", "aria-label": "State" }, tabs), el("span", {}, unpinButton, hostChoice)), body),
    help.root);
  editor.addEventListener("scroll", placeMarker);
  narrow.addEventListener("change", look);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && more.open) { more.open = false; more.firstChild.focus(); }
    if (e.target !== document.body && !root.contains(e.target)) return;
    if (help.root.open || e.target === editor || e.target.tagName === "SELECT" || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowRight") { e.preventDefault(); stepButton.click(); }
    if (e.key === "ArrowLeft") { e.preventDefault(); backButton.click(); }
    if (e.key === "?") { e.preventDefault(); ask("start"); }
  });
  document.addEventListener("pointerdown", (e) => { if (!more.contains(e.target)) more.open = false; });

  async function choose(file) {
    const response = await fetch(new URL(`examples/${file}.roce`, base));
    if (!response.ok) { problem.textContent = "That example could not be downloaded."; return; }
    editor.value = (await response.text()).trimEnd();
    note = examples.get(file);
    original = { source: editor.value };
    editor.scrollTop = 0;
    load();
    tell("vb_open");
  }

  let typing;
  function edited() {
    changedBy = "edit";
    clearTimeout(typing);
    renderProgram();
    typing = setTimeout(load, 150);
  }

  /** Makes a suggested change to the example as it was written, so that one
      suggestion does not pile up on another. */
  function attempt(suggestion) {
    if (suggestion) tell("vb_try", { index: note.try.indexOf(suggestion) }, `try ${note.try.indexOf(suggestion)}`);
    replace(suggestion ? change(original.source, suggestion) : original.source);
    // After replace, whose input event says the reader typed it.
    changedBy = "try";
    load();
  }

  /** Unlike setting the value, this can be undone by the reader. */
  function replace(text) {
    editor.focus({ preventScroll: true });
    editor.select();
    if (!document.execCommand("insertText", false, text)) editor.value = text;
    editor.setSelectionRange(0, 0);
    editor.blur();
  }

  /** Puts a statement from the guide into the program, as if it were typed. */
  function add(statement) {
    tell("vb_add_statement", { statement: statement.split(" ")[0] }, null);
    const { text, line } = addStatement(editor.value, statement);
    replace(text);
    changedBy = "guide";
    editor.focus();
    load();
    const start = text.split("\n").slice(0, line).join("\n").length + (line > 0 ? 1 : 0);
    editor.setSelectionRange(start, text.indexOf("\n", start) < 0 ? text.length : text.indexOf("\n", start));
    editor.scrollTop = Math.max(0, line - 4) * parseFloat(getComputedStyle(editor).lineHeight);
  }

  function load() {
    clearTimeout(typing);
    stop();
    losses = [];
    pinned = false;
    host = 0;
    record();
    if (editor.value === original.source) Object.assign(original, { results: results(states), texts: beats.map((beat) => beat.text), memory: contents() });
    clearTimeout(settling);
    if (onEvent) settling = setTimeout(tellProgram, SETTLE_MS);
    go(0);
  }

  function record() {
    states = engine.record(editor.value, losses);
    tally(states);
    beats = beatsOf(states, editor.value, every);
    stage.open(states, beats, everything);
    faultsSeen = new Set();
    slider.max = beats.length;
    slider.disabled = beats.length === 0;
    // Past a few dozen beats only the ones of note are drawn.
    marks.replaceChildren(...beats.map((beat, i) => (beat.key || beats.length <= 40) && el("i", { class: `${beat.bad ? "rs-fault" : ""}${beat.key ? " rs-key" : ""}`, style: `left:${((i + 1) / beats.length) * 100}%` })).filter(Boolean));
  }

  /** What each region holds in the end. */
  const contents = () => {
    const end = states.at(-1);
    return new Map(end.hosts.flatMap((h, i) => h.regions.map((r) => [r.name, engine.memory(end, i, r).join()])));
  };

  /** Tells the run again, and returns to the same moment of it. */
  function rerun(state) {
    record();
    const same = states.findIndex((s) => s.steps === state.steps && s.losses === state.losses);
    at = -1;
    go(same <= 0 ? 0 : beats.findIndex((beat) => beat.to >= same) + 1);
  }

  /** Index of the next beat of note, or of the last one. */
  function next() {
    const found = beats.findIndex((beat, i) => i >= at && beat.key);
    return found < 0 ? beats.length - 1 : found;
  }

  /** A reader who moves on before a beat has finished playing gets the next one
      complete, or the news at its end would never be seen. That holds until
      they slow down. */
  function step(to) {
    const now = performance.now();
    hurried = playing || (hurried && now - stepped < HURRY_MS);
    stepped = now;
    stop();
    go(to, !hurried);
  }

  /** Undoes the loss that the current beat tells of. */
  function restore() {
    stop();
    const before = states[beats[at - 1].from];
    losses = losses.slice(0, before.losses);
    rerun(before);
    stepButton.focus();
  }

  function lose(flight) {
    tell("vb_lose_packet");
    stop();
    const state = states[beats[at - 1]?.to ?? 0];
    losses = [...losses.slice(0, state.losses), { step: state.steps, flight: flight.id }];
    chosen = stage.chosen = null;
    pinned = false;
    record();
    const told = beats.findIndex((beat) => beat.byHand && states[beat.to].losses === losses.length);
    go(told + 1);
    body.querySelector('[data-key="restore"]')?.focus();
  }

  /** Shows the picture after "target" beats, played or at once. */
  async function go(target, play = false) {
    const mine = ++generation;
    const fresh = target !== at;
    at = Math.max(0, Math.min(beats.length, target));
    if (at > 0 && at === beats.length) {
      const changed = editor.value !== original.source;
      tell("vb_finish", { changed }, `finish ${changed}`);
    }
    const beat = beats[at - 1];
    const after = states[beat?.to ?? 0];
    const before = states[beat?.from ?? 0];
    if (fresh) {
      page = undefined;
      if (!after.wire.some((f) => f.id === chosen)) chosen = stage.chosen = null;
      if (!pinned) follow();
      place = beat ? (beat.place === "switch" ? "switch" : beat.place) : 0;
    }
    renderCaption(beat, after);
    renderControls();
    renderProgram(after);
    look();
    const played = play && beat && !reduced.matches;
    playing = played;
    // The news waits until the drawing has told it.
    if (played) renderState({ quiet: true });
    const left = beat?.notes.findLast((n) => ["packet_sent", "packet_resent"].includes(n.kind))?.flight ?? beat?.notes.find((n) => ["pause_sent", "unpause_sent"].includes(n.kind))?.flight;
    const leaving = after.wire.some((f) => f.id === left && f.hop !== "in_switch") ? left : null;
    if (played) {
      const ticks = after.now - before.now;
      if (ticks > 0 && before.wire.length > 0) {
        stage.draw(at, { resting: true, still: true });
        const arriving = beat.notes.findLast((n) => ["packet_arrived", "pause_arrived", "unpause_arrived"].includes(n.kind))?.flight;
        await travel(beat, before, ticks, arriving, mine);
        if (mine !== generation) return false;
      }
      const length = stage.draw(at, { tempo });
      stage.drawWire(after.wire, after.now, leaving, leaving);
      await pause(length);
      if (mine !== generation) return false;
      renderState({ pulse: true });
      await pause(STAGE_PAUSE * tempo);
      if (mine !== generation) return false;
    } else {
      stage.draw(at, { still: true });
      renderState();
    }
    stage.drawWire(after.wire, after.now, leaving);
    playing = false;
    return true;
  }

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Moves the packets through the time that passes before a beat acts. */
  function travel(beat, before, ticks, arriving, mine) {
    const length = Math.min(beat.parts.length > 1 ? 2400 : 900, 250 + ticks * 35) * tempo;
    const start = performance.now();
    let index = beat.from;
    return new Promise((resolve) => {
      const frame = (time) => {
        const done = Math.max(0, (time - start) / length);
        if (mine !== generation || done >= 1) return resolve();
        const now = before.now + done * ticks;
        const drawn = index;
        while (index < beat.to && states[index + 1].now <= now) index += 1;
        if (index !== drawn) stage.drawMiddle(index);
        stage.drawWire(states[index].wire, now, arriving);
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  }

  async function run() {
    const mine = ++runs;
    running = true;
    renderControls();
    while (running && at < beats.length) {
      const shown = await go(at + 1, true);
      if (mine !== runs) return;
      if (!shown) break;
      const fault = beats[at - 1].notes.find((n) => isBad(n))?.kind;
      if (fault && !faultsSeen.has(fault)) {
        faultsSeen.add(fault);
        break;
      }
      await pause(HOLD_MS * tempo);
      if (mine !== runs) return;
    }
    stop();
  }

  function stop() {
    runs += 1;
    running = false;
    renderControls();
  }

  /** Opens the panel for the step in view. The story is followed from its
      start, so that a step looks the same however it was reached. The example's
      own panel opens the run and closes it. */
  function follow() {
    panel = "About";
    if (at === 0) return;
    for (const beat of beats.slice(0, at)) turnTo(beat);
    if (at === beats.length) panel = "About";
  }

  /** Opens the panel a beat changed, unless the open one is among them. */
  function turnTo(beat) {
    const found = FIRST.filter((name) => beat.changes[name]);
    const fault = found.find((name) => Object.values(beat.changes[name]).includes("fault") && (name !== "Packet" || beat.byHand));
    if (beat.lead ?? fault) panel = beat.lead ?? fault;
    else if (!beat.changes[panel]) panel = found[0] ?? panel;
    const where = beat.changes[panel];
    if (where) host = Number(Object.keys(where)[0]);
  }

  function pin(name, h) {
    panel = name;
    if (h !== undefined && h !== null) host = h;
    pinned = true;
    page = undefined;
    renderState();
  }

  function unpin() {
    pinned = false;
    follow();
    renderState();
  }

  function look() {
    stage.look(narrow.matches ? place : "all");
    for (const [id, b] of places) b.setAttribute("aria-pressed", String(id === place));
  }

  function renderControls() {
    off(stepButton, at === beats.length);
    off(jumpButton, at === beats.length);
    off(runButton, at === beats.length && !running);
    runButton.textContent = running ? "Pause" : "Run";
    off(backButton, at === 0);
    slider.value = at;
    slider.setAttribute("aria-valuetext", at === 0 ? "start" : `${at} of ${beats.length}`);
    count.textContent = `${at} of ${beats.length}, tick ${states[beats[at - 1]?.to ?? 0]?.now ?? 0}`;
    [...marks.children].forEach((mark) => mark.classList.toggle("rs-past", parseFloat(mark.style.left) <= (at / beats.length) * 100 + 0.01));
  }

  function renderCaption(beat, after) {
    const last = at === beats.length;
    const broken = last && ["invalid", "stuck", "stopped"].includes(after.status);
    caption.className = `rs-caption rs-at-${beat ? (beat.place === "switch" || beat.parts.some((part) => part.place !== beat.place) ? "switch" : HOSTS[beat.place]) : "a"}${beat?.bad || beat?.byHand || broken ? " rs-fault" : ""}`;
    const end = broken ? ` Line ${after.line}: ${after.message}.` : last && after.status === "running" ? " The run is longer than this page follows." : "";
    caption.textContent = ((beat?.text ?? (broken ? "" : beats.length === 0 ? "Write a program below, or choose an example." : `${note && editor.value === original.source ? `${note.summary} ` : ""}Press Step to begin, or Guide to see how this works.`)) + end).trim();
  }

  function renderProgram(state) {
    gutter.textContent = editor.value.split("\n").map((_, i) => i + 1).join("\n");
    if (!state) return;
    const wrong = ["invalid", "stuck", "stopped"].includes(state.status);
    marker.hidden = state.line === 0;
    marker.dataset.line = state.line;
    marker.classList.toggle("rs-fault", wrong);
    // A poll is in view for most of a run, and is not what sends the packets.
    const waits = !wrong && at > 0 && at < beats.length && /^\s*(poll|wait)\b/.test(editor.value.split("\n")[state.line - 1] ?? "");
    marker.dataset.says = waits ? "waiting here" : "";
    problem.textContent = wrong ? `Line ${state.line}: ${state.message}.` : "";
    const height = parseFloat(getComputedStyle(editor).lineHeight);
    const top = (state.line - 1) * height;
    if (document.activeElement !== editor && state.line > 0 && (top < editor.scrollTop || top + 2 * height > editor.scrollTop + editor.clientHeight)) editor.scrollTop = top - editor.clientHeight / 2;
    placeMarker();
  }

  function placeMarker() {
    const height = parseFloat(getComputedStyle(editor).lineHeight);
    marker.style.transform = `translateY(${(marker.dataset.line - 1) * height - editor.scrollTop}px)`;
    gutter.style.transform = `translateY(${-editor.scrollTop}px)`;
  }

  /** "quiet" shows the state a beat starts from, before any of its news. */
  function renderState({ pulse = false, quiet = false } = {}) {
    const beat = quiet ? undefined : beats[at - 1];
    const found = beat?.changes ?? {};
    const origin = quiet ? beats[at - 1].from : 0;
    const after = states[beat?.to ?? origin];
    names.forEach((name, i) => {
      const where = Object.entries(found[name] ?? {});
      const fault = where.some(([, how]) => how === "fault");
      tabs[i].className = `${where.length > 0 ? "rs-news" : ""}${fault ? " rs-fault" : ""}${pulse && where.length > 0 ? " rs-pulse" : ""}`;
      tabs[i].setAttribute("aria-pressed", String(name === panel));
      tabs[i].setAttribute("aria-label", title(name) + where.map(([h, how]) => `, ${how} at host ${HOSTS[h]}`).join(""));
      tabs[i].lastChild.replaceChildren(...where.map(([h, how]) => el("b", { class: how === "fault" ? "rs-fault" : null }, HOSTS[h] + (how === "fault" ? "!" : ""))));
    });
    hostChoice.hidden = !PANELS[panel].perHost;
    hostTabs.forEach((b, h) => b.setAttribute("aria-pressed", String(h === host)));
    unpinButton.hidden = !pinned;
    // Panels of one direction need to know who sends. When both hosts do,
    // the host in view decides.
    const senders = [0, 1].filter((h) => states.at(-1).hosts[h].qp.sends_posted > 0);
    const from = senders.length === 1 ? senders[0] : host;
    const tanks = stage.tanks;
    const reads = states.at(-1).hosts.some((s) => s.counters.notifications_sent > 0);
    const notified = reads ? [0, 1].find((h) => states.at(-1).hosts[h].limiter.cuts > 0) ?? from : from;
    const sent = beat?.notes.findLast((n) => ["packet_sent", "packet_resent", "pause_sent", "unpause_sent"].includes(n.kind))?.flight;
    // What a list may fill below the PSN strip, at 21 pixels a row when the
    // page's root font is 16.
    const unit = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    const changed = states.length > 0 && editor.value !== original.source;
    const first = changed ? beats.findIndex((b, i) => b.text !== original.texts[i]) : -1;
    const room = narrow.matches ? 0 : body.parentElement.clientHeight / unit - 136;
    refill(body, ...PANELS[panel].draw({
      note, links: note?.file === start ? links : [], original: changed ? original.results : null, onTry: attempt, onUndo: () => attempt(null), onDifference: first >= 0 ? () => { stop(); go(first + 1); } : null,
      differs: changed && panel === "About" && after.status !== "invalid" ? [...contents()].filter(([name, bytes]) => original.memory.has(name) && original.memory.get(name) !== bytes).map(([name]) => name) : [],
      engine, states, before: states[beat?.from ?? origin], after, beat, h: host, upTo: beat?.to ?? origin, narrow: narrow.matches,
      from: panel === "DCQCN" ? notified : from,
      to: tanks.length === 1 ? tanks[0] : Number(Object.keys(found.Switch ?? {})[0] ?? 1 - from),
      lost: missing(beats, quiet ? at - 1 : at, states), rows: Math.max(4, Math.floor(room / 21)), packetId: beat?.byHand ? beat.notes[0].flight : chosen ?? sent ?? null, onLose: lose, onRestore: restore, laterLosses: losses.length > (states[beat?.to ?? origin].losses ?? 0),
      view: { page, turn: (n) => { page = n; renderState(); }, header, choose: (name) => { header = name; renderState(); } },
    }).flat(2).filter(Boolean));
  }

  chooser.value = start;
  await choose(start);
}
