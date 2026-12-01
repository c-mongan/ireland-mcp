import { expect, it } from "vitest";
import { fetchServiceLink, serviceLinksFor, serviceRecords } from "./serviceLinks.js";

it("withholds a failed review from both discovery and previously saved result ids", () => {
  const pending = serviceRecords.map(record => ({ ...record, reviewed: false }));
  expect(() => serviceLinksFor("water outage", pending)).toThrow(/pending review/);
  expect(() => fetchServiceLink("official-service:water-supply", pending)).toThrow(/No reviewed official service link/);
  expect(serviceLinksFor("water quality statistics", pending)).toEqual([]);
});

it.each([
  "Is there a water outage near 12 Example Road?",
  "Has the water supply been cut off at 12 Example Road?",
  "Why has my water been disrupted today?",
  "My water is off at 12 Example Road",
  "My water's off at 12 Example Road",
  "My water’s off at 12 Example Road",
  "I have no running water at 12 Example Road",
  "My water was shut off at 12 Example Road"
])("keeps water-supply questions on the official handoff path: %s", (query) => {
  expect(serviceLinksFor(query)).toEqual([expect.objectContaining({ id: "official-service:water-supply" })]);
});

it("does not replace a water-quality dataset search with an outage handoff", () => {
  expect(serviceLinksFor("Was the water quality monitoring station shut off in 2024?")).toEqual([]);
});
