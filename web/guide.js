// SPDX-License-Identifier: MIT

// The guide: how to use the page, every statement with a button that adds it
// to the program, the meaning of the picture, and what the model leaves out.

import { el, svg } from "./elements.js";
import { STATEMENTS, WRITING } from "./language.js";
import { BOXES, LEFT_OUT, size, TERMS } from "./words.js";

const START = [
  ["This example", "The first tab says what to watch and what to try. Apply makes a change for you, and the tab then compares the two runs."],
  ["Choose or write a program", "The list at the top left holds examples. The program itself is at the bottom left, and you can type in it: the run follows as you type."],
  ["Add a statement", "Press Add a line above the program, and then Add beside a statement. It goes where it belongs, with the regions it needs."],
  ["Step", "One thing happens, and the sentence at the top says what. Packets that do nothing new share a step in a long run; View can give each its own. The right and left arrow keys step too."],
  ["Jump", "On to the next thing of note: a fault, a mark, a rate change, a completion."],
  ["Run", "Plays the steps, and stops at each new kind of fault."],
  ["The slider", "Goes to any step. Its tall marks are the steps of note, red ones once a fault has been passed."],
  ["See inside", "Click a block for its state in the tabs below. The tabs follow the steps until you choose one yourself; Pinned × lets them follow again."],
  ["Break something", "Click a packet on a cable to see its headers, then press Lose this packet. Put it back undoes that."],
];
const TRY = [
  ["Lose a packet by hand", "In One RDMA WRITE, step until a packet is on the cable, click it and lose it. Host b asks for it again."],
  ["Lose an ACK by hand", "In One RDMA WRITE, step until an ACK is on the cable, click it and lose it. Watch what the retry timer does."],
  ["Squeeze the replay buffer", "In One RDMA WRITE, add replay 2 and latency 100. See how long the port stands idle."],
];

const block = (kind, className) => svg("g", { class: `rs-block rs-${kind} ${className}` },
  svg("rect", { x: 3, y: 5, width: 74, height: 26, rx: 5, class: "rs-box" }), svg("path", { d: "M6 10V26", class: "rs-edge" }), svg("text", { x: 14, y: 22, class: "rs-name" }, "Block"));
const chip = (className, says) => svg("g", { class: `rs-packet ${className}`, transform: "translate(40 18)" }, svg("rect", { x: -17, y: -12, width: 34, height: 24, rx: 5 }), svg("text", { x: 0, y: 4.5, "text-anchor": "middle" }, says));
const level = (kind, name) => [svg("line", { x1: 4, x2: 40, y1: 18, y2: 18, class: `rs-level ${kind}` }), svg("text", { x: 45, y: 22, class: `rs-level-name ${kind}` }, name)];
const KEY = [
  ["Blocks", [
    [block("path", ""), "Not part of this step. The grey line is its state, and a bar shows how full it is."],
    [block("path", "rs-lit"), "Part of this step. Indigo moves packets, amber keeps state, blue is host memory."],
    [block("path", "rs-lit rs-peak"), "The block to look at in this step."],
    [block("path", "rs-lit rs-peak rs-fault"), "Something went wrong here, or was held back."],
    [svg("g", { class: "rs-badge", transform: "translate(40 18)" }, svg("circle", { r: 9 }), svg("text", { x: 0, y: 4, "text-anchor": "middle" }, "1")), "The order of things within a step."],
    [svg("text", { x: 8, y: 22, class: "rs-value" }, svg("tspan", { class: "rs-old" }, "3"), " → 4"), "A number before and after the step."],
  ]],
  ["Packets", [
    [chip("", "07"), "A packet, named by the last two digits of its PSN."],
    [chip("rs-solid", "07"), "The packet this step is about."],
    [chip("rs-ce", "07"), "Marked CE by the switch: it met a queue."],
    [chip("rs-fault", "XOFF"), "A PFC pause. XON lets the port go on. A red number is a NAK."],
    [svg("g", { class: "rs-lost", transform: "translate(40 18)" }, svg("path", { d: "M-7 -7l14 14M7 -7l-14 14" })), "Lost here, until a resend or a later answer makes up for it."],
    [svg("g", { class: "rs-paused", transform: "translate(40 18)" }, svg("line", { y1: -14, y2: 14 })), "This port is paused by PFC."],
  ]],
  ["The switch and its graphs", [
    [[svg("rect", { x: 22, y: 4, width: 36, height: 9, class: "rs-queued" }), svg("rect", { x: 22, y: 14, width: 36, height: 9, class: "rs-queued rs-ce" }), svg("rect", { x: 22, y: 24, width: 36, height: 9, class: "rs-other" })], "Packets in the queue: plain, marked CE, and from other hosts."],
    [level("rs-stop", "XOFF"), "Past XOFF the sender is paused. At XON it may go on."],
    [level("rs-mark", "Kmin"), "Above Kmin some packets are marked, above Kmax all of them."],
    [[svg("rect", { x: 22, y: 4, width: 36, height: 28, class: "rs-held" })], "The time for which the sender was paused."],
  ]],
  ["Tabs", [
    [el("span", { class: "rs-tabs" }, el("button", { type: "button", tabindex: -1, class: "rs-news" }, "PSN", el("span", { class: "rs-tags" }, el("b", {}, "b")))), "Changed in this step, at host b."],
    [el("span", { class: "rs-tabs" }, el("button", { type: "button", tabindex: -1, class: "rs-news rs-fault" }, "PSN", el("span", { class: "rs-tags" }, el("b", { class: "rs-fault" }, "b!")))), "Changed by a fault, at host b."],
  ]],
];

const terms = (list) => el("dl", {}, list.map(([term, ...text]) => [el("dt", {}, term), el("dd", {}, text.join(" "))]));
const number = (value) => (Array.isArray(value) ? value.map(number).join(" ") : typeof value === "number" ? size(value) : value);

/** "config" holds the defaults, and "add" takes the line a reader chose. */
export function guide(config, add) {
  const root = el("dialog", { class: "rs-dialog", "aria-label": "Guide" });
  const entry = (s) => el("div", { class: "rs-entry" },
    el("button", { type: "button", "aria-label": `Add ${s.add}`, onclick: () => { root.close(); add(s.add); } }, "Add"),
    el("code", {}, s.form),
    el("span", {}, s.says, (s.low !== undefined || s.initial) && el("small", {}, [s.low !== undefined && `${size(s.low)} to ${size(s.high)}`, s.initial && `default ${number(s.initial(config))}`].filter(Boolean).join(", "))));
  const pages = {
    start: ["How to use it", [
      el("section", {}, terms(START)),
      el("section", {}, el("h4", {}, "Try this"), terms(TRY)),
    ]],
    statements: ["Statements", [
      el("p", {}, WRITING),
      STATEMENTS.map(([name, note, list]) => el("section", { class: "rs-entries" }, el("h4", {}, name), el("p", {}, note), list.map(entry))),
    ]],
    terms: ["Terms", [el("section", {}, terms(TERMS))]],
    key: ["Reading the picture", [
      el("div", { class: "rs-key-list rs-still" }, KEY.map(([name, list]) => el("section", {}, el("h4", {}, name),
        list.map(([sample, says]) => el("div", { class: "rs-sample" }, sample instanceof HTMLElement ? sample : svg("svg", { viewBox: "0 0 80 36", width: 80, height: 36, "aria-hidden": "true" }, sample), el("span", {}, says)))))),
      el("section", {}, el("h4", {}, "What each block does, and what its grey line says"), el("div", { class: "rs-boxes" }, terms(Object.values(BOXES).map(([name, does, line]) => [name, `${does[0].toUpperCase()}${does.slice(1)}. Shows ${line}.`])))),
    ]],
    limits: ["What is left out", [el("section", {}, terms(LEFT_OUT))]],
  };
  const tabs = Object.entries(pages).map(([id, [name]]) => el("button", { type: "button", onclick: () => show(id) }, name));
  const body = el("div", { class: "rs-guide", tabindex: 0 });
  root.append(el("div", { class: "rs-guide-head" }, el("div", { class: "rs-tabs", role: "group", "aria-label": "Guide pages" }, tabs), el("button", { type: "button", onclick: () => root.close() }, "Close")), body);
  root.addEventListener("click", (e) => { if (e.target === root) root.close(); });
  function show(id) {
    Object.keys(pages).forEach((name, i) => tabs[i].setAttribute("aria-pressed", String(name === id)));
    body.replaceChildren(...pages[id][1].flat());
    body.scrollTop = 0;
  }
  return { root, open: (id) => { show(id); if (!root.open) root.showModal(); } };
}
