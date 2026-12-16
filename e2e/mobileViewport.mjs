import { expect } from "@playwright/test";

// Mobile browser profiles don't display a keyboard. Exercise both resizing
// and panning of the visual viewport, leaving the layout viewport unchanged.
export async function withKeyboard(page, field, check) {
  const change = (opened) => page.evaluate((opened) => {
    const viewport = window.visualViewport;
    for (const [name, value] of [["height", innerHeight - 275], ["offsetTop", 36]]) {
      if (opened) Object.defineProperty(viewport, name, { configurable: true, value });
      else delete viewport[name];
    }
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
  }, opened);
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
