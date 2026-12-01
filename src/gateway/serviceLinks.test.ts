import { expect, it } from "vitest";
import { fetchServiceLink, providerQuery, reviewedServiceLinksFor, serviceLinksFor, serviceRecords } from "./serviceLinks.js";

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
  "MY WATER’S OFF AT 12 EXAMPLE ROAD",
  "I have no running water at 12 Example Road",
  "My water was shut off at 12 Example Road",
  "My water has gone off",
  "My water has been turned off",
  "My water went off",
  "My water shutoff is affecting 12 Example Road",
  "My water is off at 12 Quality Street",
  "My water has been turned off at 12 Power Street",
  "A water outage after a power cut",
  "My water was shut-off at 12 Example Road",
  "My tap is dry at 12 Example Road",
  "The tap has run dry at 12 Example Road",
  "Our water has not been running at 12 Sample Road",
  "My water hasn’t been running at 12 Sample Road",
  "Dry-taps after a power-cut on Power Street",
  "Power Street: is the water cut off?",
  "Why are the taps dry near the water works?",
  "Is there a water outage today, 1 December 2026, near 12 Sample Road?",
  "Is the water off at 2026 Sample Road?",
  "Is the water off today in 2026 Sample Road?",
  "Is the water off today in 2026 Sample Rd.?"
])("keeps water-supply questions on the official handoff path: %s", (query) => {
  expect(serviceLinksFor(query)).toEqual([expect.objectContaining({ id: "official-service:water-supply" })]);
});

it("does not replace a water-quality dataset search with an outage handoff", () => {
  expect(serviceLinksFor("Was the water quality monitoring station shut off in 2024?")).toEqual([]);
  expect(serviceLinksFor("Was the electricity shut off at the water treatment plant?")).toEqual([]);
  expect(serviceLinksFor("Historical water outage records in Dublin in 2024")).toEqual([]);
  expect(serviceLinksFor("Was the power shut off at the water plant?")).toEqual([]);
  expect(serviceLinksFor("Was there a water outage in Dublin in 2024?")).toEqual([]);
  expect(serviceLinksFor("Water supply interruptions in Dublin in 2024")).toEqual([]);
  expect(serviceLinksFor("At the water pump, was the electricity shut off?")).toEqual([]);
  expect(serviceLinksFor("On Water Street, is the gas supply cut off?")).toEqual([]);
  expect(serviceLinksFor("Was there a water outage in 2024 on Sample Road?")).toEqual([]);
  expect(serviceLinksFor("On Water Rd., is the gas supply cut off?")).toEqual([]);
});

it.each([
  ["Has a food product been recalled?", undefined],
  ["Is there a water outage near me?", undefined],
  ["My water meter is not working at 12 Example Road", undefined],
  ["How many times has my water been off at 12 Example Road?", undefined],
  ["Is the water off today in 2026 Sample Rd.?", undefined],
  ["food recall statistics 2024", "food recall statistics 2024"],
  ["food recall statistics for Cork in 2023", "food recall statistics"],
  ["food recall statistics 2023 2024", "food recall statistics 2023 2024"],
  ["On Water Street, water supply statistics 1999 to 2004", "water supply statistics 1999"],
  ["water outage statistics in 2024 Grange Manor", "water outage statistics"],
  ["Is the water off at flat 3, block 2019 for 2019 Sample Rise statistics", "water statistics"],
  ["My water was cut off for an unpaid bill at 12 Example Road", undefined],
  ["My water is off, should I act?", undefined],
  ["Water Services Act water supply interruptions", "water services act supply interruptions"],
  ["food recall statistics in 2024", "food recall statistics"],
  ["Water off at 2019 Abbey Mews, any Dáil debate?", "water dail debate"],
  ["My water is off at 2024, Sample Road - any statistics?", "water statistics"],
  ["My water is off, call me 087 2024 555 for statistics", "water statistics"],
  ["Has my food delivery been recalled? Policy number 1999", undefined],
  ["My water is off since my account number changed", undefined],
  ["food recall regulations", "food recall regulations"],
  ["Dáil debate on water outages", "dail debate water outages"],
  ["Water outage statistics for D02 X285 near Mary's house", "water outage statistics"],
  ["Was batch L1234 of Brand X infant formula recalled in 2025?", undefined],
  ["How many infant formula recalls by Brand X in 2025? Dataset please", "infant formula recalls 2025 dataset"],
  ["Show me FSAI food alert figures for my county", "fsai food alert figures"]
])("sanitises %s for search providers as %s", (query, expected) => {
  expect(providerQuery(query)).toBe(expected);
});

it.each([
  ["Boil water notice for 12 Example Road Ballymun", "official-service:water-supply"],
  ["Is my water safe to drink at 12 Example Road", "official-service:water-supply"],
  ["Why is my water pressure so low at 12 Example Rd", "official-service:water-supply"],
  ["Is Brand X baby formula recalled? batch L123", "official-service:food-alerts"],
  ["Water outage statistics for D02 X285 near Mary's house", "official-service:water-supply"]
])("matches the handoff for %s", (query, id) => {
  expect(serviceLinksFor(query)).toEqual([expect.objectContaining({ id })]);
});

it.each(["On Water Street, is the gas supply cut off?", "Was the electricity shut off at the water treatment plant?", "Was the water quality monitoring station shut off in 2024?", "car recall", "product recall", "Recall of Brand X chicken", "pressure washer recall", "allergy season alert"])(
  "does not treat %s as a handoff", (query) => {
    expect(serviceLinksFor(query)).toEqual([]);
  }
);

it("matches an address after 'in <number>' with any street suffix as a supply question, not history", () => {
  expect(serviceLinksFor("Is the water off in 2024 Sample Close?")).toEqual([expect.objectContaining({ id: "official-service:water-supply" })]);
});

it("lists only reviewed links without throwing", () => {
  const pending = serviceRecords.map(record => ({ ...record, reviewed: false }));
  expect(reviewedServiceLinksFor("water outage", pending)).toEqual([]);
  expect(reviewedServiceLinksFor("water outage")).toEqual([expect.objectContaining({ id: "official-service:water-supply" })]);
});
