// SPDX-License-Identifier: MIT

// The simulator's page. It draws what the module reports and decides nothing
// about the hardware: if a fact is missing here, the module should report it.

import { el } from "./elements.js";
import { Engine } from "./engine.js";
import { PANELS } from "./panels.js";
import { Stage } from "./stage.js";
import { headline, HOSTS, isBad, noteText, STATEMENTS } from "./words.js";

const SPEEDS = { Slow: 60, Normal: 22, Fast: 6 };

export async function mount(root, { base, examples }) {
  const engine = await Engine.open(new URL("rnic-sim.wasm", base));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let state = null;
  let log = [];
  let running = false;
  let busy = false;
  let shownHost = 0;
  let shownPanel = "WQE";
  let chosen = null;
  // Raised by anything that replaces the state, so that an animation still
  // running for the old one knows to give up.
  let generation = 0;

  const editor = el("textarea", { class: "rs-editor", spellcheck: "false", autocapitalize: "off", autocomplete: "off", wrap: "off", "aria-label": "Program", oninput: () => load() });
  const marker = el("div", { class: "rs-marker", "aria-hidden": "true" });
  const gutter = el("div", { class: "rs-gutter", "aria-hidden": "true" });
  const verdict = el("p", { class: "rs-verdict", role: "status" });
  const clock = el("output", { class: "rs-clock", "aria-label": "Time" });
  const stepText = el("div", { class: "rs-step", "aria-live": "polite" });
  const history = el("ol", { class: "rs-log", "aria-label": "Steps so far; choose one to return to it" });
  const panel = el("div", { class: "rs-panel" });
  const stage = new Stage({
    onPacket: (id) => { stop(); chosen = id; stage.select(id); show("Packet"); },
    onBlock: (host, name) => { if (host !== null) shownHost = host; show(name); },
  });

  const button = (text, title, onclick) => el("button", { type: "button", title, onclick }, text);
  const backButton = button("Back", "One step back (left arrow)", () => { stop(); back(); });
  const stepButton = button("Step", "One step forward (right arrow)", () => { stop(); forward(true); });
  const runButton = button("Run", "Run until the end", () => (running ? stop() : run()));
  const endButton = button("To the end", "Run to the end at once", () => { stop(); toEnd(); });
  const resetButton = button("Restart", "Return to the start", () => { stop(); goTo(0); });
  runButton.classList.add("rs-primary");
  const speed = el("select", { "aria-label": "Speed" }, Object.keys(SPEEDS).map((name) => el("option", { selected: name === "Normal" }, name)));
  const chooser = el("select", { "aria-label": "Example program", onchange: () => choose(chooser.value) },
    examples.map(([group, list]) => el("optgroup", { label: group }, list.map(([file, title]) => el("option", { value: file }, title)))));

  const choice = (names, pick, label) => {
    const buttons = names.map((name, i) => button(name, null, () => pick(i)));
    return { buttons, root: el("div", { class: "rs-tabs", role: "group", "aria-label": label }, buttons) };
  };
  const panelNames = Object.keys(PANELS);
  const panelChoice = choice(panelNames.map((name) => PANELS[name].name ?? name), (i) => show(panelNames[i]), "Structure");
  const hostChoice = choice(HOSTS.map((name) => `Host ${name}`), (i) => { shownHost = i; show(shownPanel); }, "Host");

  root.classList.add("rs");
  root.replaceChildren(
    el("div", { class: "rs-controls" },
      el("label", { class: "rs-field" }, "Example", chooser),
      el("div", { class: "rs-buttons" }, resetButton, backButton, stepButton, runButton, endButton),
      el("label", { class: "rs-field" }, "Speed", speed), clock),
    stage.root,
    el("div", { class: "rs-left" },
      el("h3", {}, "Program"),
      el("div", { class: "rs-code" }, gutter, el("div", { class: "rs-text" }, marker, editor)),
      verdict,
      el("details", { class: "rs-help" }, el("summary", {}, "All statements"),
        STATEMENTS.map(([title, list]) => [el("h5", {}, title), el("dl", {}, list.map(([code, text]) => [el("dt", {}, code), el("dd", {}, text)]))]))),
    el("div", { class: "rs-middle" }, el("h3", {}, "Steps"), stepText, history),
    el("div", { class: "rs-right" }, el("h3", {}, "State"), panelChoice.root, hostChoice.root, panel));
  editor.addEventListener("scroll", placeMarker);
  root.addEventListener("keydown", (e) => {
    if (e.target === editor || e.target.tagName === "SELECT" || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowRight") { e.preventDefault(); stepButton.click(); }
    if (e.key === "ArrowLeft") { e.preventDefault(); backButton.click(); }
  });

  async function choose(file) {
    stop();
    const response = await fetch(new URL(`examples/${file}.rnic`, base));
    if (!response.ok) { verdict.textContent = "That example could not be downloaded."; return; }
    editor.value = await response.text();
    load();
  }

  function load() {
    stop();
    generation++;
    chosen = null;
    stage.select(null);
    engine.load(editor.value);
    state = engine.state();
    log = [];
    render();
  }

  const sample = () => ({ now: state.now, rates: state.hosts.map((host) => host.limiter.rate), queues: state.ports.map((port) => port.bytes) });

  function advance() {
    const line = state.line;
    if (engine.sim.sim_step(1) === 0) return false;
    state = engine.state();
    const texts = state.notes.map(noteText);
    if (texts.length === 0) texts.push(`Line ${line} runs: ${editor.value.split("\n")[line - 1].split("#")[0].trim()}`);
    log.push({ step: state.steps, texts, headline: state.notes.length > 0 ? noteText(headline(state.notes)) : texts[0], bad: state.notes.some(isBad), ...sample() });
    return true;
  }

  function lose(id) {
    stop();
    // The packet drawn mid-flight may have landed in the state behind it.
    if (!engine.sim.sim_lose(id)) return;
    generation++;
    state = engine.state();
    const text = `${noteText(state.notes.at(-1))} You did that.`;
    log.push({ step: state.steps, texts: [text], headline: text, bad: true, byHand: true, ...sample() });
    chosen = null;
    stage.select(null);
    render();
  }

  async function forward(animate) {
    if (busy || state.status !== "running") return;
    const before = state;
    if (!advance()) return;
    const mine = ++generation;
    const ticks = state.now - before.now;
    if (animate && ticks > 0 && before.wire.length > 0 && !reduced.matches) {
      busy = true;
      const length = Math.min(1400, Math.max(120, ticks * SPEEDS[speed.value]));
      await new Promise((resolve) => {
        const start = performance.now();
        const frame = (at) => {
          const done = Math.min(1, (at - start) / length);
          if (mine !== generation || done === 1) return resolve();
          stage.drawWire(before.wire, before.now + done * ticks);
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      busy = false;
      if (mine !== generation) return;
    }
    render();
  }

  function back() {
    if (state.steps > 0) goTo(state.steps - 1);
  }

  function goTo(step) {
    generation++;
    engine.sim.sim_go_to(step);
    state = engine.state();
    // Returning to a step undoes a loss made by hand just after it.
    log = log.filter((entry) => entry.step < step || (entry.step === step && !entry.byHand));
    render();
  }

  function toEnd() {
    generation++;
    while (state.status === "running" && advance());
    render();
  }

  async function run() {
    running = true;
    renderControls();
    while (running && state.status === "running") {
      await forward(true);
      const pause = reduced.matches ? 400 : SPEEDS[speed.value] * 14;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
    running = false;
    renderControls();
  }

  function stop() {
    running = false;
    renderControls();
  }

  function show(name) {
    shownPanel = name;
    renderPanel();
  }

  function renderControls() {
    if (state === null) return;
    const over = state.status !== "running";
    runButton.textContent = running ? "Pause" : "Run";
    runButton.disabled = over && !running;
    stepButton.disabled = endButton.disabled = over;
    backButton.disabled = resetButton.disabled = state.steps === 0;
  }

  function placeMarker() {
    const height = parseFloat(getComputedStyle(editor).lineHeight);
    marker.style.transform = `translateY(${(state.line - 1) * height - editor.scrollTop}px)`;
    marker.hidden = state.line === 0;
    marker.classList.toggle("rs-wrong", ["invalid", "stuck", "stopped"].includes(state.status));
    gutter.style.transform = `translateY(${-editor.scrollTop}px)`;
  }

  function followLine() {
    const height = parseFloat(getComputedStyle(editor).lineHeight);
    const line = (state.line - 1) * height;
    if (document.activeElement === editor || state.line === 0) return;
    if (line < editor.scrollTop || line + 2 * height > editor.scrollTop + editor.clientHeight) editor.scrollTop = line - editor.clientHeight / 2;
  }

  function renderPanel() {
    panelChoice.buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(panelNames[i] === shownPanel)));
    hostChoice.buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === shownHost)));
    hostChoice.root.hidden = !PANELS[shownPanel].perHost;
    const samples = [{ now: 0, rates: [65536, 65536], queues: [0, 0] }, ...log];
    panel.replaceChildren(...PANELS[shownPanel].draw({ state, host: state.hosts[shownHost], h: shownHost, engine, samples, chosen, onLose: lose }).flat(2).filter(Boolean));
  }

  function render() {
    gutter.textContent = editor.value.split("\n").map((_, i) => i + 1).join("\n");
    followLine();
    placeMarker();
    clock.textContent = `tick ${state.now}`;
    verdict.textContent = {
      running: state.steps === 0 ? "Ready." : "Running.", done: "Finished. The hardware is quiet.",
    }[state.status] ?? `Line ${state.line}: ${state.message}.`;
    verdict.classList.toggle("rs-wrong", !["running", "done"].includes(state.status));
    stage.render(state, engine);
    const last = log.at(-1);
    stepText.replaceChildren(...(last ? [el("strong", {}, `Step ${last.step}, tick ${last.now}`), el("ul", {}, last.texts.slice(0, 8).map((t) => el("li", {}, t)), last.texts.length > 8 && el("li", {}, `and ${last.texts.length - 8} more`))]
      : [el("strong", {}, "Nothing has run yet."), el("p", {}, "Step through the program, or run it. Choose a block to see its state, or a packet to see its headers and lose it.")]));
    history.replaceChildren(...log.slice(-300).map((entry) => el("li", { class: entry.bad ? "rs-bad-row" : null }, button([el("span", {}, `${entry.step}`), entry.headline], null, () => { stop(); goTo(entry.step); }))));
    history.scrollTop = history.scrollHeight;
    renderPanel();
    renderControls();
  }

  await choose(examples[0][1][0][0]);
}
