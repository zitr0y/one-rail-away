import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearOriginAction, emptyClickAction, swapDest } from "./lib/selection";
import { armedTarget, routeMapClick, type ActiveField } from "./lib/mapclick";
import MapView from "./components/Map";
import JourneyPlanner from "./components/JourneyPlanner";
import AboutDialog from "./components/AboutDialog";
import MessageArea, { type Message } from "./components/MessageArea";
import { TIME_MAX } from "./components/TimeSlider";
import { busAlternative, busStarts, withBus, withBusStops, withoutBus } from "./lib/bus";
import { api, latestOnly } from "./lib/api";
import { buildCityLookup, cityForStation } from "./lib/cities";
import { localDate } from "./lib/booking";
import { unionReach } from "./lib/cityunion";
import { bestTrip, journeysWithin, type MaxTrains } from "./lib/geojson";
import { cityLabel } from "./lib/planner";
import { findOrigin, findStation, linkName, readTrip, writeTrip, type Trip } from "./lib/urlState";
import type { FeaturePick } from "./lib/pickfeature";
import type { BusFile, CityGroups, ReachFile, Station } from "./lib/types";
import { keepKinds } from "./lib/trainkinds";
import {
  journeyStart, legDates, linkedJourney, nextStart, readLegs, readStartDate, skipStop, withNights, writeLegs,
  type CityOrigin, type LegLink, type TripLeg,
} from "./lib/trip";
import { placeName } from "./lib/stationNames";
import { useTheme } from "./lib/theme";
import { useRememberedSwitch, withMinZoom } from "./lib/smallStations";
import { smallStationList, smallStationReach, withSmallStations } from "./lib/feeders";
import { appLayoutClassName, collapsedJourneySummary, type SheetState, useMobileLayout, useVisibleHeight } from "./lib/mobileLayout";
import Header from "./components/Header";

/** The reach with the bus trips from `ids` added. Without them the trains still show. */
async function addBus(reach: ReachFile, ids: string[], bus: BusFile | null): Promise<ReachFile> {
  if (!bus) return reach;
  const starts = busStarts(ids, bus);
  try {
    return withBus(reach, starts, await Promise.all(starts.map((s) => api.getBusReach(s.id))), bus);
  } catch (error) {
    if (reach.destinations.length === 0) throw error; // nothing but buses here
    console.error(error);
    return { ...reach, bus: "failed" };
  }
}

async function fetchCityReach(
  city: string, memberIds: string[], bus: BusFile | null,
): Promise<ReachFile> {
  const results = await Promise.allSettled(memberIds.map((id) => api.getReach(id)));
  const reaches = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  if (reaches.length === 0) throw new Error(`No reach data for ${city}`);
  return addBus(unionReach(reaches), memberIds, bus);
}

async function fetchReach(station: Station, bus: BusFile | null): Promise<ReachFile> {
  if (!station.small) {
    const trains = station.only_bus
      ? { origin: station.id, computed_at: "", sample_date: "", destinations: [] }
      : await api.getReach(station.id);
    return addBus(trains, [station.id], bus);
  }
  const hubs = station.small.out.map((ride) => api.getReach(ride.hub));
  const reaches = (await Promise.allSettled(hubs)).flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : []);
  if (reaches.length === 0) throw new Error(`No reach data for ${station.name}`);
  return addBus(smallStationReach(station, reaches), [], bus);
}

const queryFor = (trip: Trip, legs: LegLink[], start: string) =>
  writeTrip(writeLegs(window.location.search, legs, start), window.location.hostname, trip);
const legLinks = (legs: TripLeg[]): LegLink[] => legs.map(({ from, destination, trip, nights, byBus }) =>
  ({ from, to: linkName(destination), trains: trip.j.trains, nights, byBus }));
const urlFor = (query: string) => window.location.pathname + query;

export default function App() {
  const [mainStations, setStations] = useState<Station[]>([]);
  const [regional, setRegional] = useState<Station[] | null>(null);
  // The bus stops: loaded once the switch is on. "missing" when the server has none.
  const [busFile, setBusFile] = useState<BusFile | "failed" | "missing" | null>(null);
  const [cityGroups, setCityGroups] = useState<CityGroups>({});
  const [cityOrigin, setCityOrigin] = useState<CityOrigin | null>(null);
  const [mainReach, setReach] = useState<ReachFile | null>(null);
  const [initialTrip] = useState(() => readTrip(window.location.search, window.location.hostname));
  const [initialLegs] = useState(() => readLegs(window.location.search));
  const [tripMode, setTripMode] = useState(initialLegs.length > 0); // every pick becomes the next stop
  const [legs, setLegs] = useState<TripLeg[]>([]);
  const [startDate, setStartDate] = useState(
    () => readStartDate(window.location.search, localDate()) ?? localDate(1));
  const [maxTrains, setMaxTrains] = useState<MaxTrains>(initialTrip.maxTrains);
  const [maxMinutes, setMaxMinutes] = useState(initialTrip.maxMinutes);
  // True until the trip in the address bar is on screen; the address is not rewritten meanwhile.
  const [restoring, setRestoring] = useState(true);
  const [citiesLoaded, setCitiesLoaded] = useState(false);
  const [stationsFailed, setStationsFailed] = useState(false);
  const [loadingReach, setLoadingReach] = useState(false);
  const [notice, setNotice] = useState<Message | null>(null);
  const [selectedDest, setSelectedDest] = useState<string | null>(null);
  const [byBus, setByBus] = useState(false); // the bus was chosen although a train goes there
  const [activeField, setActiveField] = useState<ActiveField>(null);
  const [theme, toggleTheme] = useTheme();
  const [busOn, setBusOn] = useRememberedSwitch("ose-flixbus", initialTrip.bus || initialLegs.some((leg) => leg.byBus));
  const [longDistance, setLongDistance] = useRememberedSwitch("ose-long-distance", initialTrip.from !== null);
  const [regionalOn, setRegionalOn] = useRememberedSwitch("ose-regional", initialTrip.from !== null);
  const mobile = useMobileLayout();
  useVisibleHeight();
  const [sheetState, setSheetState] = useState<SheetState>("collapsed");
  const previousMobile = useRef(mobile);
  const [aboutOpen, setAboutOpen] = useState(false);
  const aboutButtonRef = useRef<HTMLButtonElement>(null);
  const closeAbout = useCallback(() => {
    setAboutOpen(false);
    aboutButtonRef.current?.focus();
  }, []);

  const small = useMemo(
    () => regional && regionalOn ? withMinZoom(regional, mainStations) : [],
    [regional, regionalOn, mainStations]);
  const bus = busOn && busFile !== null && typeof busFile === "object" ? busFile : null;
  const stations = useMemo(
    () => [...(bus ? withBusStops(mainStations, bus) : mainStations), ...small],
    [mainStations, small, bus]);
  const reach = useMemo(
    () => mainReach && keepKinds(withSmallStations(
      bus ? mainReach : withoutBus(mainReach), small, cityOrigin?.memberIds ?? [mainReach.origin],
    ), longDistance, regionalOn),
    [mainReach, bus, small, cityOrigin, longDistance, regionalOn]);
  const stationsById = useMemo(() => new Map(stations.map((s) => [s.id, s])), [stations]);
  const cities = useMemo(() => buildCityLookup(cityGroups), [cityGroups]);

  const loadStations = useCallback(() => {
    setStationsFailed(false);
    api.getStations().then((r) => setStations(r.stations)).catch((error) => {
      console.error(error);
      setStationsFailed(true);
    });
  }, []);

  useEffect(() => {
    loadStations();
    api.getCities().catch(() => ({})).then((groups) => {
      setCityGroups(groups);
      setCitiesLoaded(true);
    });
    api.getFeeders().then((file) => setRegional(smallStationList(file))).catch((error) => {
      console.error(error); // the map works without the regional stations
      setRegional([]);
    });
  }, [loadStations]);

  const restored = useRef(false);
  useEffect(() => {
    if (!busOn || busFile !== null) return;
    api.getBusStations().then((file) => file ?? "missing" as const).catch((error) => {
      console.error(error);
      return "failed" as const;
    }).then((file) => {
      setBusFile(file);
      // A visitor who left the switch on isn't told on every visit that it is gone.
      if (file === "failed" || (file === "missing" && restored.current)) {
        setNotice({ text: "FlixBus routes aren’t available right now." });
      }
    });
  }, [busOn, busFile]);

  // Shared by every reach-fetching handler below so only the latest selection's
  // result is ever applied, even if an older fetch resolves after a newer one
  // (AX) — covers re-clicks, the city fan-out, promote-on-clear, and swap.
  const reachGuard = useRef(latestOnly<ReachFile>());

  /** Fetch a reach and apply it. Nothing on screen changes until it has arrived,
   *  so a failed fetch leaves the current selection intact. */
  const loadReach = useCallback(
    (name: string, fetchReach: () => Promise<ReachFile>, onLoaded: (r: ReachFile) => void) => {
      setNotice(null);
      setLoadingReach(true);
      reachGuard.current(fetchReach())
        .then((r) => {
          if (!r) return; // superseded or cancelled
          setLoadingReach(false);
          setRestoring(false);
          setReach(r);
          onLoaded(r);
        })
        .catch((error) => {
          console.error(error);
          setLoadingReach(false);
          setNotice({
            text: `Couldn’t load the routes from ${name}.`,
            onRetry: () => loadReach(name, fetchReach, onLoaded),
          });
        });
    }, []);

  const cancelReachLoad = useCallback(() => {
    reachGuard.current.cancel();
    setLoadingReach(false);
    setRestoring(false);
    setNotice(null);
  }, []);

  const selectOrigin = useCallback((id: string) => {
    restored.current = true; // the visitor's pick wins over the address bar
    const station = stationsById.get(id);
    const name = station?.name ?? "this station";
    if (station && !station.has_reach) {
      cancelReachLoad();
      setNotice({ text: `No timetable for trains from ${name} yet.` });
      return;
    }
    if (!station) return;
    loadReach(name, () => fetchReach(station, bus), () => {
      setCityOrigin(null);
      setSelectedDest(null);
      setByBus(false);
      setActiveField("to"); // auto-advance arming to To
    });
  }, [stationsById, bus, loadReach, cancelReachLoad]);

  const selectCityOrigin = useCallback((city: string, memberIds: string[]) => {
    restored.current = true;
    loadReach(city, () => fetchCityReach(city, memberIds, bus), () => {
      setCityOrigin({ city, memberIds });
      setSelectedDest(null);
      setByBus(false);
      setActiveField("to");
    });
  }, [bus, loadReach]);

  // The switch was turned on after the start was picked: load its buses too.
  useEffect(() => {
    if (!bus || !mainReach || mainReach.bus || loadingReach) return;
    const station = stationsById.get(mainReach.origin);
    if (cityOrigin) {
      const { city, memberIds } = cityOrigin;
      loadReach(city, () => fetchCityReach(city, memberIds, bus), () => {});
    } else if (station) {
      loadReach(station.name, () => fetchReach(station, bus), () => {});
    }
    // loadingReach is left out: a failed load must wait for Retry, not loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bus, mainReach]);

  const clearSelection = useCallback(() => {
    cancelReachLoad();
    setLegs([]);
    setCityOrigin(null);
    setReach(null);
    setSelectedDest(null);
    setByBus(false);
    setActiveField(null);
  }, [cancelReachLoad]);

  /** The journeys of a shared trip, up to the first one that no longer exists. */
  const restoreLegs = useCallback(async (links: LegLink[]): Promise<TripLeg[]> => {
    const found = await Promise.all(links.map(async (link): Promise<TripLeg | null> => {
      const from = findOrigin(link.from, stations, cityGroups, link.byBus);
      if (!from) return null;
      const isCity = from.kind === "city";
      const reach = await (isCity
        ? fetchCityReach(from.city, from.memberIds, bus) : fetchReach(from.station, bus)).catch(() => null);
      if (!reach) return null;
      const { destinations } = withSmallStations(reach, small, isCity ? from.memberIds : [reach.origin]);
      const destination = findStation(
        link.to, destinations.flatMap((d) => stationsById.get(d.id) ?? []), link.byBus);
      const trip = destination
        && linkedJourney(destinations.find((d) => d.id === destination.id)!, link.trains, link.byBus);
      const start = trip && (journeyStart(trip.j, stationsById) ?? stationsById.get(reach.origin));
      return trip && start ? {
        from: link.from, start, destination, trip, byBus: link.byBus, nights: link.nights,
        reach, cityOrigin: isCity ? from : null,
      } : null;
    }));
    const missing = found.indexOf(null);
    return (missing < 0 ? found : found.slice(0, missing)) as TripLeg[];
  }, [stations, stationsById, cityGroups, small, bus]);

  /** Show the trip the address bar asks for: on load, and on Back / Forward. */
  const restoreFromUrl = useCallback(() => {
    const trip = readTrip(window.location.search, window.location.hostname);
    const links = readLegs(window.location.search);
    const start = readStartDate(window.location.search, localDate()) ?? localDate(1);
    let restoredLegs: TripLeg[] = [];
    const applyFilters = () => {
      setMaxTrains(trip.maxTrains);
      setMaxMinutes(trip.maxMinutes);
    };
    const fixUrl = (shown: Trip) =>
      window.history.replaceState(null, "", urlFor(queryFor(shown, legLinks(restoredLegs), start)));
    const showStartPage = (problem?: string) => {
      fixUrl({ ...trip, from: null, to: null });
      clearSelection();
      applyFilters();
      if (problem) setNotice({ text: problem });
    };

    setTripMode(links.length > 0);
    if (!trip.from) return showStartPage();
    if ((trip.bus || links.some((leg) => leg.byBus)) && !busOn) { // Back to a bus trip: load the buses first
      restored.current = false;
      setBusOn(true);
      return;
    }
    const from = findOrigin(trip.from, stations, cityGroups, trip.bus);
    if (!from) return showStartPage(`No station called “${trip.from}” here. Please pick another start.`);
    if (from.kind === "station" && !from.station.has_reach) {
      return showStartPage(`No timetable for trains from ${from.station.name} yet.`);
    }
    const fromName = from.kind === "city" ? from.label : from.station.name;
    setRestoring(true);
    loadReach(
      fromName,
      async () => {
        restoredLegs = await restoreLegs(links);
        return from.kind === "city" ? fetchCityReach(from.city, from.memberIds, bus) : fetchReach(from.station, bus);
      },
      (r) => {
        setLegs(restoredLegs);
        if (links.length) setStartDate(start);
        const origins = from.kind === "city" ? from.memberIds : [r.origin];
        const reachable = withSmallStations(r, small, origins).destinations.flatMap((d) => stationsById.get(d.id) ?? []);
        const to = trip.to ? findStation(trip.to, reachable, trip.bus) : undefined;
        fixUrl({
          ...trip, from: from.kind === "city" ? from.label : linkName(from.station), to: to ? linkName(to) : null,
          small: Boolean(to?.small || (from.kind === "station" && from.station.small)
            || restoredLegs.some((leg) => leg.start.small || leg.destination.small)),
          bus: trip.bus && r.bus !== undefined,
        });
        setCityOrigin(from.kind === "city" ? from : null);
        setSelectedDest(to?.id ?? null);
        setByBus(trip.bus);
        setActiveField("to");
        applyFilters();
        if (restoredLegs.length < links.length) {
          setNotice({ text: "Part of this trip isn’t in the current timetable and was left out." });
        } else if (trip.to && !to) setNotice({ text: `No ${bus ? "" : "train "}trip found from ${fromName} to “${trip.to}”.` });
      },
    );
  }, [stations, stationsById, cityGroups, small, bus, busOn, setBusOn, loadReach, clearSelection, restoreLegs]);

  // mainStations: bus or small stations alone can arrive first (browser cache).
  // Only a link to a small station has to wait for those.
  const dataReady = mainStations.length > 0 && citiesLoaded && (!initialTrip.small || regional !== null)
    && (!busOn || busFile !== null);
  useEffect(() => {
    if (!dataReady) return;
    if (!restored.current) {
      restored.current = true;
      if (readTrip(window.location.search, window.location.hostname).from) restoreFromUrl();
      else setRestoring(false); // keep anything already picked while the data was loading
    }
    window.addEventListener("popstate", restoreFromUrl);
    return () => window.removeEventListener("popstate", restoreFromUrl);
  }, [dataReady, restoreFromUrl]);

  const clearDest = useCallback(() => {
    cancelReachLoad(); // a pending swap must not bring the destination back
    setSelectedDest(null);
  }, [cancelReachLoad]);

  /** Takes the last journey off the trip and picks again from where it started. */
  const removeLastLeg = useCallback(() => {
    const last = legs[legs.length - 1];
    cancelReachLoad();
    setLegs(legs.slice(0, -1));
    setReach(last.reach);
    setCityOrigin(last.cityOrigin);
    setSelectedDest(null);
    setByBus(false);
    setActiveField("to");
  }, [legs, cancelReachLoad]);

  const onClearOrigin = useCallback(() => {
    if (legs.length) return removeLastLeg();
    // Only a station with its own reach file can take over as origin.
    const promotable = selectedDest && stationsById.get(selectedDest)?.has_reach;
    const action = clearOriginAction(promotable ? selectedDest : null);
    if ("clearAll" in action) clearSelection();
    else selectOrigin(action.promote);
  }, [legs, removeLastLeg, selectedDest, stationsById, clearSelection, selectOrigin]);

  const selectDest = useCallback((id: string) => {
    setNotice(null);
    setSelectedDest(id);
    setByBus(false);
  }, []);

  /** The search also lists trips with more trains than the stop filter allows:
   *  picking one raises the filter. The map only offers trips within it. */
  const pickSearchedDest = (id: string) => {
    const d = reach?.destinations.find((x) => x.id === id);
    const within = d ? journeysWithin(d, filterMinutes) : [];
    if (within.length) {
      setMaxTrains(Math.max(maxTrains, Math.min(...within.map((j) => j.trains))) as MaxTrains);
    }
    selectDest(id);
  };

  const swapSelection = useCallback(() => {
    if (!selectedDest || !reach) return;
    const station = stationsById.get(selectedDest);
    if (!station) return;
    loadReach(station.name, () => fetchReach(station, bus), (newReach) => {
      setCityOrigin(null);
      const { destinations } = withSmallStations(newReach, small, [newReach.origin]);
      setSelectedDest(swapDest(destinations, reach.origin));
    });
  }, [selectedDest, reach, stationsById, small, bus, loadReach]);

  // At the top of the slider ("max") there is no upper time limit.
  const filterMinutes = maxMinutes >= TIME_MAX ? Infinity : maxMinutes;
  const armed = armedTarget(activeField, reach !== null);

  const origin = reach ? stationsById.get(reach.origin) : undefined;
  const dest = selectedDest && reach
    ? reach.destinations.find((d) => d.id === selectedDest) : undefined;
  const destination = dest ? stationsById.get(dest.id) : undefined;
  const trip = dest && bestTrip(dest, maxTrains, filterMinutes, byBus);
  const busTrip = useMemo(
    () => bus && reach && destination
      ? busAlternative(reach, destination, stationsById, maxTrains, filterMinutes) : null,
    [bus, reach, destination, stationsById, maxTrains, filterMinutes]);

  const switchBus = (show: boolean) => {
    if (!show && loadingReach) cancelReachLoad(); // it may be for a bus stop
    if (show && busFile === "failed") setBusFile(null); // try again
    if (!show && origin?.only_bus) onClearOrigin();
    else if (!show && dest?.journeys.length === 0) clearDest();
    setByBus(false);
    setBusOn(show);
  };

  const switchRegional = (show: boolean) => {
    if (!show && loadingReach) cancelReachLoad(); // it may be for a small station
    if (!show && origin?.small) onClearOrigin();
    else if (!show && destination?.small) clearDest();
    setRegionalOn(show);
  };

  // Keep the address bar shareable: a new origin or destination adds a Back
  // step, moving a filter only updates the current one.
  const fromName = cityOrigin ? cityLabel(cityOrigin.city) : origin ? linkName(origin) : null;
  const toName = destination ? linkName(destination) : null;
  const smallTrip = Boolean(origin?.small || destination?.small
    || legs.some((leg) => leg.start.small || leg.destination.small));
  const onlyBus = dest?.journeys.length === 0; // still a bus trip when the filters hide it
  const isBusTrip = Boolean(origin?.only_bus || onlyBus || trip?.d.mode === "bus");
  const next = tripMode && trip && destination ? nextStart(destination, stations) : null;
  useEffect(() => {
    if (restoring || next) return; // a picked stop is about to join the trip
    const query = queryFor({ from: fromName, to: toName, maxTrains, maxMinutes, small: smallTrip, bus: isBusTrip }, legLinks(legs), startDate);
    if (query === window.location.search) return;
    const shown = readTrip(window.location.search, window.location.hostname);
    const oldLink = shown.to !== null && readLegs(window.location.search).length > 0;
    const newTrip = !oldLink && (shown.from !== fromName || shown.to !== toName);
    window.history[newTrip ? "pushState" : "replaceState"](null, "", urlFor(query));
  }, [restoring, fromName, toName, maxTrains, maxMinutes, smallTrip, isBusTrip, legs, startDate, next]);

  const dates = legDates(startDate, legs.map((leg) => leg.nights));
  const tripRows = [
    ...legs.map((leg, i) => ({ ...leg, date: dates[i] })),
    ...(trip && origin && destination ? [{ start: origin, destination, trip, date: dates[legs.length] }] : []),
  ];

  // In a trip a picked journey is kept at once, and its end is the next start.
  useEffect(() => {
    if (!tripMode || restoring || !next || !trip || !mainReach || !origin || !destination || !fromName) return;
    const leg: TripLeg = {
      from: fromName, start: journeyStart(trip.j, stationsById) ?? origin, destination, trip,
      byBus: trip.d.mode === "bus", nights: 1, reach: mainReach, cityOrigin,
    };
    const city = cityForStation(next.id, cityGroups);
    loadReach(
      city?.city ?? next.name,
      () => city ? fetchCityReach(city.city, city.memberIds, bus) : fetchReach(next, bus),
      () => {
        setLegs([...legs, leg]);
        setCityOrigin(city);
        setSelectedDest(null);
        setByBus(false);
        setActiveField("to");
        setSheetState("collapsed"); // mobile: show the map with the places to go next
      });
    // Only a new pick adds a stop; after a failed load its message offers Retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripMode, restoring, selectedDest]);
  /** Removing the first or last journey shortens the trip, one in the middle skips its stop. */
  const removeJourney = (index: number) => {
    if (index === legs.length) return clearDest();
    if (index === legs.length - 1) return removeLastLeg();
    if (index === 0) return setLegs(legs.slice(1));
    const [leg, after] = [legs[index], legs[index + 1]];
    const reached = withSmallStations(leg.reach, small, leg.cityOrigin?.memberIds ?? [leg.reach.origin]);
    const joined = skipStop(leg, after, reached, maxTrains, stationsById, cities.cityForStation);
    if (!joined) {
      setNotice({ text: `No trip found from ${placeOf(leg.start)} to ${placeOf(after.destination)}, so the stop stays.` });
      return;
    }
    setNotice(null);
    setLegs([...legs.slice(0, index), joined, ...legs.slice(index + 2)]);
  };
  const placeOf = (station: Station) => cities.cityForStation(station.id) ?? placeName(station.name);
  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) await navigator.share({ title: "My trip", url });
      else {
        await navigator.clipboard.writeText(url);
        setNotice({ text: "Link copied." });
      }
    } catch (error) {
      if ((error as Error).name === "AbortError") return; // the visitor closed the share menu
      setNotice({ text: "Couldn’t copy the link. Copy it from the address bar." });
    }
  };

  const collapsedSummary = tripMode ? null : collapsedJourneySummary(dest, maxTrains, filterMinutes, byBus);
  const hasContext = collapsedSummary !== null;

  useEffect(() => {
    if (!previousMobile.current && mobile) setSheetState("collapsed");
    previousMobile.current = mobile;
  }, [mobile]);


  const onStationClick = useCallback((pick: FeaturePick) => {
    const target = armedTarget(activeField, reach !== null);
    const routed = routeMapClick(pick, target);
    if (routed.action === "origin") selectOrigin(routed.id);
    else if (routed.action === "dest") selectDest(routed.id);
    else if (origin?.small && stationsById.get(routed.id)?.small) {
      setNotice({ text: "Trips between two small stations aren’t covered yet." });
    }
    // else: not reachable within the filters — the click is ignored.
  }, [activeField, reach, origin, stationsById, selectOrigin, selectDest]);

  const onEmptyClick = useCallback(() => {
    const action = emptyClickAction(selectedDest !== null, reach !== null || loadingReach);
    if (action === "clearDest") clearDest();
    else if (action === "clearAll" && legs.length === 0) clearSelection(); // a trip needs "Start over"
  }, [selectedDest, reach, loadingReach, legs, clearDest, clearSelection]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (aboutOpen) return; // the About dialog handles its own Escape
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (selectedDest) clearDest();
      else if ((reach || loadingReach) && legs.length === 0) clearSelection();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [aboutOpen, reach, loadingReach, selectedDest, legs, clearDest, clearSelection]);

  let message: Message | null = notice && { ...notice, onDismiss: () => setNotice(null) };
  if (!message && reach?.bus === "failed") {
    message = { text: "Couldn’t load the FlixBus routes. Trains are shown." };
  }
  if (loadingReach) message = { text: "Loading routes…" };
  if (stationsFailed) message = { text: "Couldn’t load the stations.", onRetry: loadStations };

  return (
    <div className={appLayoutClassName(mobile, sheetState, hasContext)}>
      <MapView stations={stations} reach={reach} maxTrains={maxTrains} maxMinutes={filterMinutes}
               selectedDest={selectedDest} byBus={byBus} theme={theme}
               cityGroups={cityGroups} armed={armed} legs={legs}
               onStationClick={onStationClick} onSelectCityOrigin={selectCityOrigin}
               onEmptyClick={onEmptyClick} mobile={mobile}
               sheetState={sheetState} sheetHasContext={hasContext} />
      <Header theme={theme} onToggleTheme={toggleTheme}
              aboutButtonRef={aboutButtonRef} onOpenAbout={() => setAboutOpen(true)} />
      <JourneyPlanner
        reach={reach} stationsById={stationsById}
        cities={cities} cityGroups={cityGroups} originLabel={cityOrigin?.city}
        origin={origin} destination={destination} dest={dest}
        maxTrains={maxTrains} maxMinutes={maxMinutes} filterMinutes={filterMinutes}
        armed={armed} mobile={mobile} sheetState={sheetState}
        collapsedSummary={collapsedSummary} onSheetStateChange={setSheetState}
        onSetOrigin={(option) => {
          setSheetState("collapsed"); // mobile: show the map with the result
          if (option.kind === "city") selectCityOrigin(option.city, option.memberIds);
          else selectOrigin(option.station.id);
        }}
        onClearOrigin={onClearOrigin}
        onSetDest={(s) => pickSearchedDest(s.id)}
        onClearDest={clearDest}
        onSwap={swapSelection}
        onArm={setActiveField}
        onMaxTrains={setMaxTrains}
        onMaxMinutes={setMaxMinutes}
        theme={theme}
        bus={busFile === "missing" ? null : busOn}
        onBus={switchBus}
        longDistance={longDistance}
        onLongDistance={setLongDistance}
        regional={regionalOn}
        onRegional={switchRegional}
        date={startDate}
        onDate={setStartDate}
        trip={tripMode ? tripRows : null}
        tripCities={legs.length ? [legs[0].start, ...legs.map((leg) => leg.destination)].map(placeOf).join(" → ") : ""}
        onStartTrip={() => {
          setTripMode(true);
          setSheetState("collapsed");
        }}
        onNights={(index, nights) => setLegs(withNights(legs, index, nights))}
        onRemove={removeJourney}
        onShare={share}
        onEndTrip={() => {
          setTripMode(false);
          clearSelection();
        }}
        byBus={byBus}
        busTrip={busTrip}
        onByBus={(next) => {
          if (next && busTrip) setSelectedDest(busTrip.d.id);
          setByBus(next);
        }}
      />
      <MessageArea message={message} />
      {aboutOpen && <AboutDialog onClose={closeAbout} />}
    </div>
  );
}
