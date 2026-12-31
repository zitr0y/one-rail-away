import { describe, expect, it } from "vitest";
import { TIME_MAX } from "../components/TimeSlider";
import type { Station } from "./types";
import { findOrigin, findStation, linkName, readTrip, writeTrip, type Trip } from "./urlState";

const station = (id: string, name: string, n_dest = 0, has_reach = true): Station =>
  ({ id, name, lat: 0, lon: 0, country: "XX", has_reach, n_dest });
const host = "onestopeurope.eu"; // defaults to 2 trains
const start: Trip = { from: null, to: null, maxTrains: 2, maxMinutes: TIME_MAX, small: false, bus: false };

describe("readTrip / writeTrip", () => {
  it("round-trips a full trip, including special characters", () => {
    const trip: Trip = {
      from: "Berlin (All stations)", to: "Łódź Fabryczna & Süd", maxTrains: 1, maxMinutes: 360, small: true, bus: true,
    };
    expect(readTrip(writeTrip("", host, trip), host)).toEqual(trip);
  });

  it("keeps the start page's address clean and unrelated parameters intact", () => {
    expect(writeTrip("", host, start)).toBe("");
    expect(writeTrip("?ref=x&from=Bern&trains=2", host, start)).toBe("?ref=x");
    expect(readTrip("", host)).toEqual(start);
  });

  it("always names the number of trains with a trip, since each domain has its own default", () => {
    expect(writeTrip("", host, { ...start, from: "Bern" })).toBe("?from=Bern&trains=2");
  });

  it("ignores nonsense hours", () => {
    for (const hours of ["0", "-3", "2.5", "x", "", "99"]) {
      expect(readTrip(`?hours=${hours}`, host).maxMinutes).toBe(TIME_MAX);
    }
  });
});

describe("finding stations by name", () => {
  const stations = [
    station("a", "Feldkirch Bahnhof", 5), station("b", "Feldkirch Bahnhof", 90),
    station("c", "Feldkirch Bahnhof", 99, false), station("d", "Zürich HB"),
  ];

  it("takes the busiest usable station when a name occurs twice", () => {
    expect(findStation("Feldkirch Bahnhof", stations, false)?.id).toBe("b");
  });

  it("ignores case and accents, and finds nothing for unknown names", () => {
    expect(findStation("zurich hb", stations, false)?.id).toBe("d");
    expect(findOrigin("Atlantis", stations, {}, false)).toBeUndefined();
  });

  it("finds a city choice", () => {
    expect(findOrigin("Berlin (All stations)", stations, { Berlin: ["x", "y"] }, false))
      .toMatchObject({ kind: "city", city: "Berlin", memberIds: ["x", "y"] });
  });

  it("opens a bus stop only from a bus link", () => {
    const stop = station("bus:1", "Strasbourg", 400);
    const both = [station("s", "Strasbourg", 50), stop];
    expect(findStation(linkName(stop), both, true)?.id).toBe("bus:1");
    expect(findStation("Strasbourg", both, true)?.id).toBe("s");
    expect(findStation("Strasbourg", [stop], false)).toBeUndefined();
    expect(findStation("Strasbourg", [stop], true)?.id).toBe("bus:1"); // links made before the suffix
  });
});
