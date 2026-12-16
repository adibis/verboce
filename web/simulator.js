// SPDX-License-Identifier: MIT

// The simulator's page. It runs a program once, keeps every state, and lets
// the reader walk through it in beats. It decides nothing about the hardware:
// if a fact is missing here, the module should report it.

import { el, refill } from "./elements.js";
import { Engine } from "./engine.js";
import { PANELS } from "./panels.js";
import { Stage } from "./stage.js";
import { beatsOf, missing } from "./story.js";
import { HOSTS, isBad, LEFT_OUT, STATEMENTS } from "./words.js";

const TEMPOS = { Slow: 1.8, Normal: 1, Fast: 0.4 };
const HOLD_MS = 800;
// Steps closer together than this come from a reader in a hurry.
const HURRY_MS = 1500;
// Between a block turning solid and the packet it made leaving the port.
const STAGE_PAUSE = 250;
// Which panel to open when a beat changes several: the rarer news first.
const FIRST = ["CQE", "MR", "Switch", "DCQCN", "PSN", "WQE", "Memory", "Packet"];
const names = Object.keys(PANELS);
const title = (name) => PANELS[name].name ?? name;

export async function mount(root, { base, examples }) {
  const engine = await Engine.open(new URL("rnic-sim.wasm", base));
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
  let panel = "WQE";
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

  // A button that cannot act stays focusable, so that a reader who reaches the
  // end by keyboard can still go back.
  const off = (button, yes) => button.setAttribute("aria-disabled", String(yes));
  const move = (act) => (e) => { if (e.currentTarget.getAttribute("aria-disabled") !== "true") act(); };
  const button = (text, hint, onclick, className) => el("button", { type: "button", title: hint, onclick, class: className }, text);
  const chooser = el("select", { "aria-label": "Example program", onchange: () => choose(chooser.value) },
    examples.map(([group, list]) => el("optgroup", { label: group }, list.map(([file, name]) => el("option", { value: file }, name)))));
  const backButton = button("Back", "One step back (left arrow)", move(() => { stop(); go(at - 1); }));
  const stepButton = button("Step", "One step forward (right arrow)", move(() => step(at + 1)), "rs-strong");
  const jumpButton = button("Jump", "On to the next fault, mark, rate change or completion", move(() => step(next() + 1)));
  const runButton = button("Run", "Play the steps, stopping at each new kind of fault", move(() => (running ? stop() : run())));
  const marks = el("div", { class: "rs-marks", "aria-hidden": "true" });
  const slider = el("input", { type: "range", min: 0, step: 1, "aria-label": "Position in the run", oninput: () => { const to = Number(slider.value); stop(); go(to); } });
  const count = el("output", { class: "rs-count" });
  const dialog = (name, groups) => el("dialog", { class: "rs-dialog", "aria-label": name },
    el("form", { method: "dialog" }, el("button", {}, "Close")), el("h3", {}, name),
    el("div", {}, groups.map(([group, list]) => el("section", {}, group && el("h4", {}, group), el("dl", {}, list.map(([term, text]) => [el("dt", {}, term), el("dd", {}, text)]))))));
  const statements = dialog("All statements", STATEMENTS);
  const leftOut = dialog("What this model leaves out", LEFT_OUT.map((item) => [null, [item]]));
  const more = el("details", { class: "rs-more" }, el("summary", { title: "Speed, all blocks, the language" }, "More"), el("div", {},
    el("label", {}, "Speed", el("select", { onchange: (e) => { tempo = TEMPOS[e.target.value]; } }, Object.keys(TEMPOS).map((name) => el("option", { selected: name === "Normal" }, name)))),
    el("label", {}, "Show every block", el("input", { type: "checkbox", onchange: (e) => { everything = e.target.checked; stop(); stage.open(states, beats, everything); go(at); } })),
    [statements, leftOut].map((d) => button(d.getAttribute("aria-label"), null, () => { more.open = false; d.showModal(); }))));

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
    el("div", { class: "rs-bar" }, chooser, el("div", { class: "rs-moves" }, backButton, stepButton, jumpButton, runButton), el("div", { class: "rs-time" }, marks, slider), count, more),
    el("div", { class: "rs-says" }, caption),
    el("div", { class: "rs-drawing" }, el("div", { class: "rs-places", role: "group", "aria-label": "Place" }, places.map(([, b]) => b)), stage.root),
    el("div", { class: "rs-program" }, el("div", { class: "rs-code" }, gutter, el("div", { class: "rs-text" }, marker, editor)), problem),
    el("div", { class: "rs-state" }, el("div", { class: "rs-tabs" }, el("span", { role: "group", "aria-label": "State" }, tabs), el("span", {}, unpinButton, hostChoice)), body),
    statements, leftOut);
  editor.addEventListener("scroll", placeMarker);
  narrow.addEventListener("change", look);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && more.open) { more.open = false; more.firstChild.focus(); }
    if (e.target !== document.body && !root.contains(e.target)) return;
    if (document.querySelector("dialog[open]") || e.target === editor || e.target.tagName === "SELECT" || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowRight") { e.preventDefault(); stepButton.click(); }
    if (e.key === "ArrowLeft") { e.preventDefault(); backButton.click(); }
  });
  document.addEventListener("pointerdown", (e) => { if (!more.contains(e.target)) more.open = false; });

  async function choose(file) {
    const response = await fetch(new URL(`examples/${file}.rnic`, base));
    if (!response.ok) { problem.textContent = "That example could not be downloaded."; return; }
    editor.value = (await response.text()).trimEnd();
    editor.scrollTop = 0;
    load();
  }

  let typing;
  function edited() {
    clearTimeout(typing);
    renderProgram();
    typing = setTimeout(load, 150);
  }

  function load() {
    clearTimeout(typing);
    stop();
    losses = [];
    pinned = false;
    panel = "MR";
    host = 0;
    record();
    go(0);
  }

  function record() {
    states = engine.record(editor.value, losses);
    beats = beatsOf(states, editor.value);
    stage.open(states, beats, everything);
    faultsSeen = new Set();
    slider.max = beats.length;
    slider.disabled = beats.length === 0;
    // Past a few dozen beats only the ones of note are drawn.
    marks.replaceChildren(...beats.map((beat, i) => (beat.key || beats.length <= 40) && el("i", { class: `${beat.bad ? "rs-fault" : ""}${beat.key ? " rs-key" : ""}`, style: `left:${((i + 1) / beats.length) * 100}%` })).filter(Boolean));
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
    losses = losses.slice(0, states[beats[at - 1].to].losses - 1);
    const to = at - 1;
    record();
    at = -1;
    go(to);
    stepButton.focus();
  }

  function lose(flight) {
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
    const beat = beats[at - 1];
    const after = states[beat?.to ?? 0];
    const before = states[beat?.from ?? 0];
    if (fresh) {
      page = undefined;
      if (!after.wire.some((f) => f.id === chosen)) chosen = stage.chosen = null;
      if (beat && !pinned) follow(beat);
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
    const left = beat?.notes.find((n) => ["packet_sent", "packet_resent"].includes(n.kind))?.flight ?? beat?.notes.find((n) => ["pause_sent", "unpause_sent"].includes(n.kind))?.flight;
    const leaving = after.wire.some((f) => f.id === left && f.hop !== "in_switch") ? left : null;
    if (played) {
      const ticks = after.now - before.now;
      if (ticks > 0 && before.wire.length > 0) {
        stage.draw(at, { resting: true, still: true });
        const arriving = beat.notes.find((n) => ["packet_arrived", "pause_arrived", "unpause_arrived"].includes(n.kind))?.flight;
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
    const length = Math.min(900, 250 + ticks * 35) * tempo;
    const start = performance.now();
    let index = beat.from;
    return new Promise((resolve) => {
      const frame = (time) => {
        const done = Math.max(0, (time - start) / length);
        if (mine !== generation || done >= 1) return resolve();
        const now = before.now + done * ticks;
        while (index < beat.to && states[index + 1].now <= now) index += 1;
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

  /** Opens the panel a beat changed, unless the open one is among them. */
  function follow(beat) {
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
    if (beats[at - 1]) follow(beats[at - 1]);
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
    count.textContent = `${at} of ${beats.length}`;
    count.title = states.length > 0 ? `Tick ${states[beats[at - 1]?.to ?? 0].now}` : "";
    [...marks.children].forEach((mark) => mark.classList.toggle("rs-past", parseFloat(mark.style.left) <= (at / beats.length) * 100 + 0.01));
  }

  function renderCaption(beat, after) {
    const last = at === beats.length;
    const broken = last && ["invalid", "stuck", "stopped"].includes(after.status);
    caption.className = `rs-caption rs-at-${beat ? (beat.place === "switch" ? "switch" : HOSTS[beat.place]) : "a"}${beat?.bad || beat?.byHand || broken ? " rs-fault" : ""}`;
    const end = broken ? ` Line ${after.line}: ${after.message}.` : last && after.status === "running" ? " The run is longer than this page follows." : "";
    caption.textContent = ((beat?.text ?? (broken ? "" : beats.length === 0 ? "Write a program below, or choose an example." : "Press Step to begin. Each step is one thing that one place does.")) + end).trim();
  }

  function renderProgram(state) {
    gutter.textContent = editor.value.split("\n").map((_, i) => i + 1).join("\n");
    if (!state) return;
    const wrong = ["invalid", "stuck", "stopped"].includes(state.status);
    marker.hidden = state.line === 0;
    marker.dataset.line = state.line;
    marker.classList.toggle("rs-fault", wrong);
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
    const start = quiet ? beats[at - 1].from : 0;
    const after = states[beat?.to ?? start];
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
    const sent = beat?.notes.find((n) => ["packet_sent", "packet_resent", "pause_sent", "unpause_sent"].includes(n.kind))?.flight;
    // What a list may fill below the PSN strip, at 21 pixels a row.
    const room = narrow.matches ? 0 : body.parentElement.clientHeight - 136;
    refill(body, ...PANELS[panel].draw({
      engine, states, before: states[beat?.from ?? start], after, beat, h: host, upTo: beat?.to ?? start, narrow: narrow.matches,
      from: panel === "DCQCN" ? notified : from,
      to: tanks.length === 1 ? tanks[0] : Number(Object.keys(found.Switch ?? {})[0] ?? 1 - from),
      lost: missing(beats, quiet ? at - 1 : at, states), rows: Math.max(4, Math.floor(room / 21)), packetId: beat?.byHand ? beat.notes[0].flight : chosen ?? sent ?? null, onLose: lose, onRestore: restore, laterLosses: losses.length > (states[beat?.to ?? start].losses ?? 0),
      view: { page, turn: (n) => { page = n; renderState(); }, header, choose: (name) => { header = name; renderState(); } },
    }).flat(2).filter(Boolean));
  }

  await choose(examples[0][1][0][0]);
}
