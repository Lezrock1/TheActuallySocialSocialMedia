import { describe, expect, it } from "vitest";
import { createRequestBudget } from "./requestBudget.js";

describe("createRequestBudget", () => {
  it("keeps visitors on a strict per-IP limit", () => {
    const budget = createRequestBudget({ now: () => 0 });
    for (let i = 0; i < 600; i++) expect(budget.hit("203.0.113.5").allowed).toBe(true);
    expect(budget.hit("203.0.113.5").allowed).toBe(false);
    expect(budget.hit("203.0.113.6").allowed).toBe(true);
  });

  it("lets many signed-in people share one address without throttling each other", () => {
    const budget = createRequestBudget({ now: () => 0 });
    for (let person = 0; person < 10; person++) {
      for (let i = 0; i < 600; i++) expect(budget.hit("198.51.100.7", `user-${person}`).allowed).toBe(true);
    }
  });

  it("limits one account per connection and bounds a whole address", () => {
    const budget = createRequestBudget({ now: () => 0 });
    for (let i = 0; i < 600; i++) expect(budget.hit("198.51.100.8", "busy").allowed).toBe(true);
    expect(budget.hit("198.51.100.8", "busy").allowed).toBe(false);
    expect(budget.hit("198.51.100.9", "busy").allowed).toBe(true);

    let blocked = 0;
    for (let person = 0; person < 11; person++) {
      for (let i = 0; i < 600; i++) if (!budget.hit("192.0.2.1", `crowd-${person}`).allowed) blocked++;
    }
    expect(blocked).toBeGreaterThan(0);
  });
});
