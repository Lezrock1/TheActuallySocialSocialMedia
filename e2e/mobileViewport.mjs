import { expect } from "@playwright/test";

export async function expectTappable(control) {
  await expect.poll(() => control.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const { height, offsetTop } = visualViewport;
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (rect.top >= offsetTop && rect.bottom <= offsetTop + height &&
      rect.width >= 44 && rect.height >= 44 && node.contains(target)) return "tappable";
    return { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, offsetTop, visibleHeight: height, hit: node.contains(target) };
  }), { message: String(control) }).toBe("tappable");
}

// Mobile browser profiles don't display a keyboard. Exercise both resizing
// and panning of the visual viewport, leaving the layout viewport unchanged.
export async function withKeyboard(page, field, check, { keyboardHeight = 275, offset = 36 } = {}) {
  const change = (opened) => page.evaluate(({ opened, keyboardHeight, offset }) => {
    const viewport = window.visualViewport;
    for (const [name, value] of [["height", innerHeight - keyboardHeight], ["offsetTop", offset]]) {
      if (opened) Object.defineProperty(viewport, name, { configurable: true, value });
      else delete viewport[name];
    }
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
  }, { opened, keyboardHeight, offset });
  await field.focus();
  await change(true);
  try {
    await expect.poll(() => field.evaluate((input) => {
      const box = input.getBoundingClientRect();
      const { offsetTop, height } = window.visualViewport;
      return box.top >= offsetTop && box.bottom <= offsetTop + height && box.height >= 43;
    })).toBe(true);
    await check();
  } finally {
    await change(false);
  }
}
