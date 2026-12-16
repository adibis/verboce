// SPDX-License-Identifier: MIT

const SVG = "http://www.w3.org/2000/svg";

export const el = (tag, attrs = {}, ...children) => fill(document.createElement(tag), attrs, children);
export const svg = (tag, attrs = {}, ...children) => fill(document.createElementNS(SVG, tag), attrs, children);

function fill(node, attrs, children) {
  for (const [name, value] of Object.entries(attrs)) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (value !== null && value !== undefined && value !== false) node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

/** Replaces what a container holds without losing the keyboard's place: the
    element with the same data-key gets the focus back. */
export function refill(container, ...children) {
  const active = document.activeElement;
  const key = active && container.contains(active) ? active.dataset.key : undefined;
  container.replaceChildren(...children);
  if (key !== undefined) container.querySelector(`[data-key="${key}"]:not(:disabled)`)?.focus({ preventScroll: true });
}

/** Lets a drawn thing be used like a button. */
export const pressable = (label, action) => ({
  tabindex: 0, role: "button", "aria-label": label, onclick: action,
  onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); action(); } },
});
