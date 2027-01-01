import type { Point } from "geojson";
import maplibregl from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  bestTrip, destinationsGeoJSON, journeyStopIds, segmentKey, segmentsGeoJSON, selectedLineGeoJSON, shown, journeyLegPaths,
  timeBucket, transferPoints, type MaxTrains,
} from "../lib/geojson";
import { buildRideTimeline, rideStateAt, TRAVERSE_MS, riderTransform, smoothBearing } from "../lib/ride";
import { busRiderSvg, riderSvg } from "../lib/ridersvg";
import { asSquare, lineColor, trackColors, reachDotColors, stationDotColors, stationNameColors, themeTokens, tripEdgeColor } from "../lib/colors";
import { firstLabelId, mergeCustomStyle } from "../lib/themeswap";
import type { Theme } from "../lib/theme";
import { buildCityLookup, cityForStation } from "../lib/cities";
import { namedStations } from "../lib/stationNames";
import { baseLineOpacity, selectedLineFilter, stationOpacityExpression } from "../lib/highlight";
import { nearestStation, type FeaturePick } from "../lib/pickfeature";
import {
  overlapStationChoices, rankTargetChoices, reachableMinTrains, rawMinTrains,
  type StationChoice, type TargetChoice,
} from "../lib/overlap";
import { veilTooltip, showVeilTooltip } from "../lib/coverage";
import { api } from "../lib/api";
import {
  dotRadiusExpression,
  reachDotRadiusExpression,
  dotStrokeWidthExpression,
  hubStrokeWidthExpression,
  lineDashExpression,
  lineWidthExpression,
  starSizeExpression,
  drawStarIcon,
  drawChangeIcon,
  drawSquare,
  plainSquareSize,
  reachSquareSize,
  MAIN_STATION_ROUTES,
} from "../lib/dots";
import { CLOSE_ZOOM, hiddenStations, overviewReach, withOverviewZoom, type HiddenStations } from "../lib/smallStations";
import { distanceKm } from "../lib/smoothPaths";
import { journeyPaths, tripStops, type TripLeg } from "../lib/trip";
import { styleUrl } from "../lib/mapstyle";
import { bundledLookupFor } from "../lib/bundle";
import { contains, reachInBox, withMargin, type Box } from "../lib/closeLines";
import { biggestNetwork, knownLinks, networkGeoJSON, nextHub, trackCurves } from "../lib/network";
import { sheetBottomInsetPx, type SheetState } from "../lib/mobileLayout";
import type { CityGroups, HubLink, ReachFile, Station } from "../lib/types";

const CLICK_LAYERS = ["reach-dots", "capital-stars", "all-stations"];
const CLICK_TOLERANCE_PX = 6;
/** TUNING POINT: a tap that hits nothing still takes the nearest station this close. */
const NEAR_MISS_PX = 22;

const START_ZOOM = 4.5;
/** TUNING POINT: the pet train's speed at START_ZOOM. Zoomed in it goes slower,
 *  so it always looks equally fast. */
const PET_KM_PER_SECOND = 28;
const PET_WIDTH_PX = 34;
const NONE_HIDDEN: HiddenStations = new Map();
const EMPTY = { type: "FeatureCollection", features: [] } as const;
/**
 * Data credits: one per timetable source in feeds.toml (keep in step with that
 * file), plus the Trainline station list used for booking ids.
 */
const DATA_ATTRIBUTION =
  "Timetable data: DELFI e.V. via GTFS.DE, CC BY 4.0 (modified) · SNCF · ÖBB · SBB · NS · Rejseplanen · FlixTrain, FlixBus · " +
  "CP – Comboios de Portugal · Trenitalia · Renfe · PKP PLK · SNCB/NMBS (CC BY 4.0) · CZPTT via Oběhy · " +
  "Železnice Slovenskej republiky (CC BY 1.0) · " +
  "Stations: Trainline EU (ODbL)";

/**
 * Stock AttributionControl auto-expands (adds "maplibregl-compact-show") from
 * onAdd, from every attribution change (tile sources can arrive AFTER map
 * load), and from every map resize — so a one-shot removal at load kept
 * reopening on iPhone. Overriding _updateCompact leaves the open/closed state
 * solely to the user's ⓘ taps (_toggleAttribution). Deliberately does NOT
 * touch "maplibregl-compact-show" here: removing it would slam the panel shut
 * under a user who opened it whenever tiles load.
 */
class CollapsedAttributionControl extends maplibregl.AttributionControl {
  override _updateCompact = () => {
    this._container?.classList.add("maplibregl-compact");
  };
}

/** Every station waits for its zoom level, the biggest ones are always there. */
const ZOOM_FILTER = [">=", ["zoom"], ["get", "min_zoom"]] as never;

/** TUNING POINTS: from afar only the hubs show, with their names. Other names
 *  come some zoom levels after their dot. */
const OTHERS_FROM_ZOOM = 5;
/** Free space around every name, in px: more space, fewer names. The stops of a
 *  chosen trip may stand closer. */
const NAME_SPACE_PX = ["interpolate", ["linear"], ["zoom"], 3, 22, 4.5, 42, 6, 42, 8, 26] as unknown as number;
const TRIP_NAME_SPACE_PX = 4;
function nameZoom(s: Station): number {
  if (s.hub) return 0;
  return Math.max((s.min_zoom ?? 0) + (s.only_bus ? 3 : 1.4), OTHERS_FROM_ZOOM + 1);
}

function stationPoints(stations: Station[], pinned = new Set<string | null | undefined>()) {
  return {
    type: "FeatureCollection",
    features: stations.map((s) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      properties: {
        id: s.id, name: s.name, n_routes: s.n_routes ?? 0, only_bus: s.only_bus ?? false,
        hub: s.hub ?? false, main: s.main ?? false,
        min_zoom: pinned.has(s.id) || s.hub ? 0 : Math.max(s.min_zoom ?? 0, OTHERS_FROM_ZOOM),
      },
    })),
  };
}

interface Props {
  stations: Station[];
  reach: ReachFile | null;
  maxTrains: MaxTrains;
  maxMinutes: number;
  selectedDest: string | null;
  byBus: boolean; // show the bus trip to selectedDest although a train goes there
  theme: Theme;
  cityGroups: CityGroups;
  armed: "from" | "to";
  legs: TripLeg[]; // the journeys already added to the trip
  onStationClick: (pick: FeaturePick) => void;
  onSelectCityOrigin: (city: string, memberIds: string[]) => void;
  onEmptyClick: () => void;
  onDrawn: () => void; // the first picture is complete: time for the data that can wait
  mobile: boolean;
  sheetState: SheetState;
  sheetHasContext: boolean;
}

export default function MapView(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const mobileLayoutListenerCleanup = useRef<(() => void) | null>(null);
  const cityPopup = useRef<maplibregl.Popup | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const lastEasedOriginId = useRef<string | null>(null);

  const { stations, reach, selectedDest, byBus, maxTrains, maxMinutes } = props;
  const [hubLinks, setHubLinks] = useState<HubLink[]>([]);
  useEffect(() => {
    api.getNetwork().then((file) => setHubLinks(file.links)).catch(() => {
      // Decoration only: the map works without the tracks.
    });
  }, []);
  const hubs = useMemo(() => new Set(hubLinks.flat()), [hubLinks]);
  const [close, setClose] = useState(false); // zoomed in: every station and line shows
  const hiddenFromAfar = useMemo<HiddenStations>(() => {
    const result = hiddenStations(stations);
    hubs.forEach((id) => result.delete(id));
    return result;
  }, [stations, hubs]);
  // From afar the lines skip the small stations. Close up they run through every stop, in
  // `area`, the surroundings of the screen.
  const [area, setArea] = useState<Box | null>(null);
  const local = useMemo<HiddenStations>(
    () => new Map(stations.filter((s) => s.local).map((s) => [s.id, null])), [stations]);
  const lineHidden = useMemo<HiddenStations>(
    () => new Map([...hiddenFromAfar, ...local]), [hiddenFromAfar, local]);
  const hidden = close ? NONE_HIDDEN : hiddenFromAfar;
  const stationsById = useMemo(
    () => new Map(withOverviewZoom(stations, hiddenFromAfar, hubs).map((s) => [s.id, s])),
    [stations, hiddenFromAfar, hubs]);
  const tracks = useMemo(() => {
    const links = knownLinks(hubLinks, stationsById);
    return { petLinks: biggestNetwork(links), curves: trackCurves(links, stationsById) };
  }, [hubLinks, stationsById]);
  // The base lines are drawn from a copy without the hidden stations; the
  // selected line and the mascot always follow the journey's real stops.
  const mainReach = useMemo(() => reach && {
    ...reach, destinations: reach.destinations
      .filter((d) => d.journeys.length > 0)
      .map((d) => (d.bus ? { ...d, bus: undefined } : d)),
  }, [reach]);
  const overview = useMemo(
    () => mainReach && !area ? overviewReach(mainReach, lineHidden, stationsById) : null,
    [mainReach, area, lineHidden, stationsById]);
  const closeUp = useMemo(
    () => mainReach && area ? reachInBox(mainReach, area, stationsById, maxTrains) : null,
    [mainReach, area, stationsById, maxTrains]);
  const lines = overview ?? closeUp;
  const overviewGeometry = useMemo(
    () => lines && bundledLookupFor(lines, stationsById), [lines, stationsById]);
  // The bus network is drawn the same way, from its own reach. Zoomed in it gets
  // all its stops, but the lines stay bundled: they would bury the trains.
  const busReach = useMemo(() => reach?.bus ? {
    ...reach, destinations: reach.destinations.flatMap((d) => d.bus ?? []),
  } : null, [reach]);
  const busHiddenFromAfar = useMemo<HiddenStations>(
    () => (busReach
      ? hiddenStations(busReach.destinations.flatMap((d) => stationsById.get(d.id) ?? [])) : NONE_HIDDEN),
    [busReach, stationsById]);
  const busHidden = close ? NONE_HIDDEN : busHiddenFromAfar;
  const busOverview = useMemo(
    () => busReach && overviewReach(busReach, busHiddenFromAfar, stationsById),
    [busReach, busHiddenFromAfar, stationsById]);
  const busOverviewGeometry = useMemo(
    () => busOverview && bundledLookupFor(busOverview, stationsById), [busOverview, stationsById]);
  // Places the overview shows as reached by bus: not those in a city where a
  // train already arrives (its station is what hides the bus stop).
  const busPlaces = useMemo(() => {
    if (!reach?.bus) return new Set<string>();
    const all = shown(reach, maxTrains, maxMinutes);
    const byTrain = new Set([reach.origin, ...all.filter(({ d }) => !d.mode).map(({ d }) => d.id)]);
    return new Set(all.filter(({ d }) =>
      d.mode === "bus" && !busHidden.has(d.id) && !byTrain.has(hidden.get(d.id) ?? ""))
      .map(({ d }) => d.id));
  }, [reach, busHidden, hidden, maxTrains, maxMinutes]);
  const trip = useMemo(() => {
    const dest = reach?.destinations.find((d) => d.id === selectedDest);
    return dest ? bestTrip(dest, maxTrains, maxMinutes, byBus) : null;
  }, [reach, selectedDest, byBus, maxTrains, maxMinutes]);
  const journey = trip?.j ?? null;
  // The chosen journey with all its real stops, in the shapes of the lines on the map.
  const tripLines = trip?.d.mode === "bus" ? busOverview : lines;
  const journeyGeometry = useMemo(
    () => tripLines && trip && bundledLookupFor(
      { ...tripLines, destinations: [...tripLines.destinations, trip.d] }, stationsById),
    [tripLines, trip, stationsById]);
  const journeyStops = useMemo(() => journey && journeyStopIds(journey), [journey]);
  const latest = {
    stationsById, hidden, lines, overviewGeometry, busOverview, busOverviewGeometry, busPlaces,
    trip, journeyStops, journeyGeometry, tracks,
  };
  const view = useRef(latest);
  view.current = latest;

  useEffect(() => {
    const m = new maplibregl.Map({
      container: container.current!,
      style: styleUrl(props.theme),
      center: [8, 50],
      zoom: START_ZOOM,
      minZoom: 2.5, // all of Europe on a phone
      // Attribution is added below as CollapsedAttributionControl: always the
      // compact ⓘ button, never auto-expanded; the timetable credits
      // (condition of use, see below) stay one tap away.
      attributionControl: false,
    });
    m.addControl(new CollapsedAttributionControl({
      compact: true,
      customAttribution: '<a href="/legal.html">Legal</a> · <a href="/privacy.html">Privacy</a>',
    }));
    m.on("zoom", () => {
      setClose(m.getZoom() >= CLOSE_ZOOM);
      if (m.getZoom() < CLOSE_ZOOM) setArea(null);
    });
    m.on("moveend", () => {
      if (m.getZoom() < CLOSE_ZOOM) return;
      const b = m.getBounds();
      const screen = { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
      // Far closer than before: less to draw than the old area holds.
      const fits = (old: Box) => contains(old, screen) && old.east - old.west < 8 * (screen.east - screen.west);
      setArea((old) => (old && fits(old) ? old : withMargin(screen)));
    });
    // Not "load": that waits for every tile, and the tracks should show before.
    let started = false; // a change of theme loads a style again
    m.on("style.load", () => {
      if (started) return;
      started = true;
      const tokens = themeTokens(propsRef.current.theme);
      m.addSource("all-stations", { type: "geojson", data: EMPTY as never });
      m.addSource("reach-lines", { type: "geojson", data: EMPTY as never });
      // Timetable credits ride on the source that draws the reach lines, so
      // MapLibre lists them in the attribution control. Several feeds (CP,
      // Trenitalia, Renfe, Rejseplanen) are "no licence / public-sector reuse"
      // sources where attribution is the CONDITION OF USE, not a courtesy —
      // see docs/data-sources.md before removing or trimming this.
      m.addSource("reach-segments", {
        type: "geojson", data: EMPTY as never, attribution: DATA_ATTRIBUTION,
      });
      m.addSource("transfer-points", { type: "geojson", data: EMPTY as never });
      m.addSource("reach-dots", { type: "geojson", data: EMPTY as never });
      m.addSource("coverage", { type: "geojson", data: EMPTY as never });
      m.addSource("station-names", { type: "geojson", data: EMPTY as never });
      m.addSource("capitals", { type: "geojson", data: EMPTY as never });
      const belowLabels = firstLabelId(m.getStyle().layers);
      m.addLayer({
        id: "coverage-veil",
        type: "fill",
        source: "coverage",
        paint: {
          "fill-color": tokens.veil,
          "fill-opacity": ["match", ["get", "tier"], "light", 0.08, 0.16] as never,
        },
      }, belowLabels);
      // Cartoon tracks between the hubs, only while no station is picked: next
      // to the journey lines they would read as a second line.
      const track = trackColors(propsRef.current.theme);
      m.addSource("hub-tracks", { type: "geojson", data: EMPTY as never });
      m.addLayer({
        id: "hub-sleepers", type: "line", source: "hub-tracks",
        paint: {
          "line-color": track.sleepers, "line-dasharray": [0.25, 0.85],
          "line-width": ["interpolate", ["linear"], ["zoom"], 2.5, 2.5, 4, 6.5, 5, 8, 8, 13],
        },
      }, belowLabels);
      m.addLayer({
        id: "hub-rails", type: "line", source: "hub-tracks",
        layout: { "line-join": "round" },
        paint: {
          "line-color": track.rails,
          "line-width": ["interpolate", ["linear"], ["zoom"], 2.5, 0.4, 4, 0.85, 5, 1, 8, 1.8],
          "line-gap-width": ["interpolate", ["linear"], ["zoom"], 2.5, 0.8, 4, 1.9, 5, 2.4, 8, 4.5], // between the rails
        },
      }, belowLabels);
      // Base layer draws deduped physical segments (backlog X): a shared trunk
      // is one feature, not one per destination. The selected layer keeps full
      // per-destination lines from "reach-lines" so its filter-by-id still works.
      m.addLayer({
        id: "reach-lines", type: "line", source: "reach-segments",
        layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "weight"] },
        paint: {
          "line-color": lineColor(propsRef.current.theme) as never,
          "line-width": lineWidthExpression(),
          "line-opacity": baseLineOpacity(false),
          "line-dasharray": lineDashExpression(),
        },
      }, belowLabels);
      m.addLayer({
        id: "reach-lines-selected", type: "line", source: "reach-lines",
        layout: { "line-cap": "round", "line-join": "round" },
        filter: selectedLineFilter(null) as never,
        paint: {
          "line-color": lineColor(propsRef.current.theme) as never,
          "line-width": 6.5,
          "line-opacity": 1,
          "line-dasharray": lineDashExpression(),
        },
      }, belowLabels);
      // The journeys of "My trip": journey colours on a dark or light edge.
      m.addSource("trip-lines", { type: "geojson", data: EMPTY as never });
      m.addSource("trip-stops", { type: "geojson", data: EMPTY as never });
      m.addLayer({
        id: "trip-edge", type: "line", source: "trip-lines",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": tripEdgeColor(propsRef.current.theme), "line-width": 9 },
      }, belowLabels);
      m.addLayer({
        id: "trip-lines", type: "line", source: "trip-lines",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": lineColor(propsRef.current.theme) as never, "line-width": 5 },
      }, belowLabels);
      m.addLayer({
        id: "all-stations", type: "circle", source: "all-stations", filter: ZOOM_FILTER,
        layout: { "circle-sort-key": ["get", "n_routes"] }, // hubs on top
        paint: {
          "circle-radius": dotRadiusExpression(),
          "circle-stroke-width": hubStrokeWidthExpression(),
          ...stationDotColors(propsRef.current.theme) as object,
        },
      });
      // Main stations are squares, drawn over their dot. The dot stays, invisible, for clicks:
      // asking a symbol layer for what was hit fails while its data is being replaced.
      m.addImage("square", drawSquare(), { pixelRatio: 2, sdf: true });
      const squares = {
        "icon-image": "square", "icon-allow-overlap": true, "icon-ignore-placement": true,
        "symbol-sort-key": ["get", "n_routes"] as never,
      };
      m.addLayer({
        id: "main-all-stations", type: "symbol", source: "all-stations",
        filter: ["all", ZOOM_FILTER, ["get", "main"]] as never, layout: { ...squares, "icon-size": plainSquareSize() },
        paint: { "icon-halo-width": hubStrokeWidthExpression(), ...asSquare(stationDotColors(propsRef.current.theme)) as object },
      });
      m.addLayer({
        id: "reach-dots", type: "circle", source: "reach-dots", filter: ZOOM_FILTER,
        layout: { "circle-sort-key": ["get", "n_routes"] }, // hubs on top
        paint: {
          "circle-radius": reachDotRadiusExpression(),
          "circle-stroke-width": dotStrokeWidthExpression(),
          ...reachDotColors(propsRef.current.theme) as object,
        },
      });
      m.addLayer({
        id: "main-reach-dots", type: "symbol", source: "reach-dots",
        filter: ["all", ZOOM_FILTER, ["get", "main"]] as never, layout: { ...squares, "icon-size": reachSquareSize() },
        paint: { "icon-halo-width": dotStrokeWidthExpression(), ...asSquare(reachDotColors(propsRef.current.theme)) as object },
      });
      m.addLayer({
        id: "origin-dot", type: "circle", source: "all-stations",
        filter: selectedLineFilter(null) as never,
        paint: {
          "circle-radius": 7, "circle-color": "#fff",
          "circle-stroke-width": 3, "circle-stroke-color": tokens.stationDot,
        },
      });
      // A theme swap can drop runtime images; MapLibre asks for them again here.
      m.on("styleimagemissing", (e) => {
        if (e.id === "star-icon") m.addImage(e.id, drawStarIcon(44), { pixelRatio: 2 });
        if (e.id === "change-icon") m.addImage(e.id, drawChangeIcon(44), { pixelRatio: 2 });
        if (e.id === "square") m.addImage(e.id, drawSquare(), { pixelRatio: 2, sdf: true });
      });
      m.addImage("star-icon", drawStarIcon(44), { pixelRatio: 2 });
      m.addLayer({
        id: "capital-stars", type: "symbol", source: "capitals",
        layout: {
          "icon-image": "star-icon",
          "icon-size": starSizeExpression() as never,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true, // else it pushes its own city's name away
        },
      });
      // Transfer signs are the TOPMOST layer: an interchange marker must
      // sit ON TOP of (and effectively replace) the station dot / capital star
      // at that same coordinate, or it is hidden beneath them.
      m.addImage("change-icon", drawChangeIcon(44), { pixelRatio: 2 });
      m.addLayer({
        id: "transfer-points", type: "symbol", source: "transfer-points",
        layout: {
          "icon-image": "change-icon",
          "icon-size": 0.95, // about 21 px, big enough to read the arrows
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
      m.addLayer({
        id: "trip-stops", type: "circle", source: "trip-stops",
        paint: {
          "circle-radius": 11, "circle-color": "#003399",
          "circle-stroke-width": 2, "circle-stroke-color": "#fff",
        },
      });
      m.addLayer({
        id: "trip-numbers", type: "symbol", source: "trip-stops",
        layout: {
          "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": 12,
          "text-allow-overlap": true, "text-ignore-placement": true,
        },
        paint: { "text-color": "#fff" },
      });
      // Our own names instead of the base map's: each sits beside its dot and
      // above all lines and dots. Close up they become full station names.
      m.addLayer({
        id: "station-names", type: "symbol", source: "station-names", filter: ZOOM_FILTER,
        layout: {
          "text-field": ["step", ["zoom"], ["get", "place"], 9, ["get", "name"]],
          "text-font": ["case", ["get", "major"],
            ["literal", ["Noto Sans Bold"]], ["literal", ["Noto Sans Regular"]]],
          "text-size": [
            "interpolate", ["linear"], ["zoom"],
            2.5, 9, 4, ["case", ["get", "major"], 12, 11], 9, ["case", ["get", "major"], 17, 14],
          ],
          "text-anchor": "left", // always right of the dot
          "text-offset": ["step", ["zoom"],
            ["case", ["get", "numbered"], ["literal", [1.25, 0]],
              ["get", "major"], ["literal", [0.8, 0]], ["literal", [0.7, 0]]],
            // Close up the dots are bigger, most of all those of main stations.
            CLOSE_ZOOM, ["case", ["get", "numbered"], ["literal", [1.25, 0]],
              ["get", "main"], ["literal", [1.1, 0]], ["literal", [0.8, 0]]]],
          "text-justify": "left",
          "text-max-width": 12,
          "text-padding": NAME_SPACE_PX,
          "symbol-sort-key": ["-", 0, ["get", "importance"]],
        } as never,
        paint: { ...stationNameColors(propsRef.current.theme), "text-halo-width": 1.5 },
      });
      m.on("click", (e) => {
        removeCityPopup();
        const hitsWithin = (px: number) => m.queryRenderedFeatures([
          [e.point.x - px, e.point.y - px], [e.point.x + px, e.point.y + px],
        ], { layers: CLICK_LAYERS }).map((f) => ({
          layer: f.layer.id, id: f.properties!.id as string,
          distance: m.project((f.geometry as Point).coordinates as [number, number]).dist(e.point),
        }));
        let hits = hitsWithin(CLICK_TOLERANCE_PX);
        if (hits.length === 0) hits = nearestStation(hitsWithin(NEAR_MISS_PX), propsRef.current.armed);
        const choices = overlapStationChoices(hits, propsRef.current.stations);
        if (choices.length === 0) {
          propsRef.current.onEmptyClick();
          return;
        }
        if (choices.length === 1) {
          selectStation(choices[0].pick);
          return;
        }
        showOverlapChoice(choices, e.lngLat);
      });

      function selectStation(pick: FeaturePick) {
        if (propsRef.current.armed === "to") {
          propsRef.current.onStationClick(pick);
          return;
        }
        const city = cityForStation(pick.id, propsRef.current.cityGroups);
        if (!city) {
          propsRef.current.onStationClick(pick);
          return;
        }
        const station = propsRef.current.stations.find((candidate) => candidate.id === pick.id);
        if (!station) {
          propsRef.current.onStationClick(pick);
          return;
        }

        const content = document.createElement("div");
        content.className = "city-origin-popup";
        const stationButton = document.createElement("button");
        stationButton.type = "button";
        stationButton.className = "city-origin-popup-station";
        stationButton.textContent = station.name;
        const cityButton = document.createElement("button");
        cityButton.type = "button";
        cityButton.className = "city-origin-popup-city";
        cityButton.textContent = `All of ${city.city}`;
        content.append(stationButton, cityButton);

        const popup = new maplibregl.Popup({
          closeButton: false, closeOnClick: false, className: "city-origin-map-popup",
        })
          .setLngLat([station.lon, station.lat])
          .setDOMContent(content)
          .addTo(m);
        cityPopup.current = popup;
        stationButton.addEventListener("click", (event) => {
          event.stopPropagation();
          popup.remove();
          if (cityPopup.current === popup) cityPopup.current = null;
          propsRef.current.onStationClick(pick);
        });
        cityButton.addEventListener("click", (event) => {
          event.stopPropagation();
          popup.remove();
          if (cityPopup.current === popup) cityPopup.current = null;
          propsRef.current.onSelectCityOrigin(city.city, city.memberIds);
        });
      }

      function showOverlapChoice(
        choices: ReturnType<typeof overlapStationChoices>, lngLat: maplibregl.LngLat,
      ) {
        const popup = new maplibregl.Popup({
          closeButton: false, closeOnClick: false, className: "overlap-station-map-popup",
        });
        const closePopup = () => {
          popup.remove();
          if (cityPopup.current === popup) cityPopup.current = null;
        };
        const content = buildOverlapPopupContent(
          choices,
          propsRef.current.armed,
          propsRef.current.cityGroups,
          propsRef.current.reach,
          propsRef.current.maxTrains,
          propsRef.current.maxMinutes,
          propsRef.current.onSelectCityOrigin,
          selectStation,
          closePopup
        );
        popup
          .setLngLat(lngLat)
          .setDOMContent(content)
          .addTo(m);
        cityPopup.current = popup;
      }
      for (const layer of ["all-stations", "reach-dots", "capital-stars"]) {
        m.on("mouseenter", layer, () => (m.getCanvas().style.cursor = "pointer"));
        m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = ""));
      }
      // className lets index.css theme the popup chrome — MapLibre's default is
      // hardcoded white, unreadable in dark mode (backlog AA).
      const veilPopup = new maplibregl.Popup({
        closeButton: false, closeOnClick: false, className: "veil-popup",
      });
      m.on("mousemove", "coverage-veil", (e) => {
        const stationHits = m.queryRenderedFeatures(e.point, { layers: CLICK_LAYERS }).length;
        if (!showVeilTooltip(stationHits)) {
          veilPopup.remove();
          return;
        }
        const tier = e.features?.[0]?.properties?.tier;
        veilPopup.setLngLat(e.lngLat).setText(veilTooltip(tier)).addTo(m);
      });
      m.on("mouseleave", "coverage-veil", () => veilPopup.remove());
      map.current = m;
      syncMobileLayout();
      // DEV-only handle for headless diagnostics (never set in production builds).
      if (import.meta.env.DEV) (window as unknown as { __map?: maplibregl.Map }).__map = m;
      // The rest of the data can wait until the map is drawn.
      m.once("idle", () => {
        propsRef.current.onDrawn();
        api.getCoverage().then((fc) => {
          (m.getSource("coverage") as maplibregl.GeoJSONSource).setData(fc as never);
        }).catch(() => {
          // Veil is decorative; a missing coverage.json (404) just means no veil.
        });
      });
      // Every sync* runs here: their effects no-op while map.current is null,
      // and props that already arrived (stations resolve before remote tiles
      // on a warm cache) never re-fire those effects after load.
      syncData();
      syncReachDots();
      syncStations();
      syncCapitals();
      syncNames();
      syncHubTracks();
      syncSelectedLine();
      syncHighlight();
      syncTransfers();
      syncTrip();
      syncRider();
      syncTheme();
    });
    return () => {
      stopRider();
      removeCityPopup();
      mobileLayoutListenerCleanup.current?.();
      m.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function removeCityPopup() {
    cityPopup.current?.remove();
    cityPopup.current = null;
  }

  function syncMobileLayout() {
    const m = map.current;
    if (!m) return;
    const { mobile, sheetState, sheetHasContext } = propsRef.current;
    const bottom = mobile
      ? sheetBottomInsetPx(window.innerHeight, sheetState, sheetHasContext)
      : 0;
    m.setPadding({ top: 0, right: 0, bottom, left: 0 });
  }

  useEffect(syncMobileLayout, [props.mobile, props.sheetState, props.sheetHasContext]);

  useEffect(() => {
    mobileLayoutListenerCleanup.current?.();
    mobileLayoutListenerCleanup.current = null;
    if (!props.mobile) return;

    const onViewportHeightChange = () => syncMobileLayout();
    const visualViewport = window.visualViewport;
    window.addEventListener("resize", onViewportHeightChange);
    visualViewport?.addEventListener("resize", onViewportHeightChange);
    const cleanup = () => {
      window.removeEventListener("resize", onViewportHeightChange);
      visualViewport?.removeEventListener("resize", onViewportHeightChange);
    };
    mobileLayoutListenerCleanup.current = cleanup;
    return () => {
      cleanup();
      if (mobileLayoutListenerCleanup.current === cleanup) {
        mobileLayoutListenerCleanup.current = null;
      }
    };
  }, [props.mobile]);

  useEffect(() => {
    if (props.armed !== "from") removeCityPopup();
  }, [props.armed]);

  function syncData() {
    const m = map.current;
    if (!m) return;
    const { reach, maxTrains, maxMinutes } = propsRef.current;
    const {
      stationsById, lines, overviewGeometry, busOverview, busOverviewGeometry, busPlaces,
    } = view.current;
    const trains = lines ? shown(lines, maxTrains, maxMinutes) : [];
    const buses = busOverview
      ? shown(busOverview, maxTrains, maxMinutes).filter(({ d }) => busPlaces.has(d.id)) : [];
    (m.getSource("reach-segments") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: [
        ...segmentsGeoJSON(buses, stationsById, busOverviewGeometry).features,
        ...segmentsGeoJSON(trains, stationsById, overviewGeometry).features,
      ],
    } as never);

    if (!reach) {
      lastEasedOriginId.current = null;
    } else if (reach.origin !== lastEasedOriginId.current) {
      const origin = stationsById.get(reach.origin);
      if (origin) {
        m.easeTo({ center: [origin.lon, origin.lat], zoom: 5 });
        lastEasedOriginId.current = reach.origin;
      }
    }
  }

  useEffect(syncData, [
    lines, overviewGeometry, busOverview, busOverviewGeometry, busPlaces,
    props.maxTrains, props.maxMinutes,
  ]);

  function syncReachDots() {
    const m = map.current;
    if (!m) return;
    const { reach, maxTrains, maxMinutes } = propsRef.current;
    const { stationsById, hidden, busPlaces, journeyStops } = view.current;
    const dots = reach ? shown(reach, maxTrains, maxMinutes)
      .filter(({ d }) => journeyStops?.includes(d.id)
        || (d.mode === "bus" ? busPlaces.has(d.id) : !hidden.has(d.id))) : [];
    (m.getSource("reach-dots") as maplibregl.GeoJSONSource).setData(
      destinationsGeoJSON(dots, stationsById, journeyStops ?? []) as never);
  }

  useEffect(syncReachDots, [
    props.reach, props.maxTrains, props.maxMinutes, stationsById, hidden, busPlaces, journeyStops,
  ]);

  // Independent of the slider: no re-tile on every maxTrains/maxMinutes tick
  // (backlog AU).
  function syncStations() {
    const m = map.current;
    if (!m) return;
    const { reach, selectedDest } = propsRef.current;
    const { stationsById, hidden, journeyStops } = view.current;
    const pinned = new Set([reach?.origin, selectedDest, ...(journeyStops ?? [])]);
    (m.getSource("all-stations") as maplibregl.GeoJSONSource).setData(stationPoints(
      [...stationsById.values()].filter((s) =>
        pinned.has(s.id) || (s.has_reach && !s.is_capital && !hidden.has(s.id))), pinned) as never);
  }

  useEffect(syncStations, [
    stationsById, props.reach, props.selectedDest, hidden, journeyStops,
  ]);

  // Only when the stations change: MapLibre's queryRenderedFeatures (every
  // click) throws while a symbol source is being re-tiled.
  function syncCapitals() {
    const m = map.current;
    if (!m) return;
    (m.getSource("capitals") as maplibregl.GeoJSONSource).setData(
      stationPoints(propsRef.current.stations.filter((s) => s.is_capital)) as never);
  }

  useEffect(syncCapitals, [props.stations]);

  function syncHubTracks() {
    const m = map.current;
    if (!m) return;
    (m.getSource("hub-tracks") as maplibregl.GeoJSONSource).setData(
      networkGeoJSON(view.current.tracks.curves) as never);
  }

  useEffect(syncHubTracks, [tracks]);

  /** The stops of "My trip", the one being picked included. */
  function numberedStops() {
    const { legs, reach, selectedDest, cityGroups } = propsRef.current;
    const { stationsById, trip } = view.current;
    const start = legs.length && trip ? stationsById.get(reach!.origin) : undefined;
    const destination = stationsById.get(selectedDest ?? "");
    return tripStops(
      start && destination ? [...legs, { start, destination }] : legs, buildCityLookup(cityGroups).cityForStation);
  }

  // Names only for what matters now: all shown stations, then the reached
  // ones, then the stops of the chosen journey.
  function syncNames() {
    const m = map.current;
    if (!m) return;
    const { reach, maxTrains, maxMinutes, cityGroups } = propsRef.current;
    const { stationsById, hidden, busPlaces, journeyStops } = view.current;
    let ids = [...stationsById.values()].filter((s) => s.has_reach && !hidden.has(s.id)).map((s) => s.id);
    if (journeyStops) ids = journeyStops;
    else if (reach) {
      ids = [reach.origin, ...shown(reach, maxTrains, maxMinutes)
        .filter(({ d }) => (d.mode === "bus" ? busPlaces.has(d.id) : !hidden.has(d.id)))
        .map(({ d }) => d.id)];
    }
    const tripIds = new Set(numberedStops().map(({ station }) => station.id));
    // A numbered stop carries its city's name, not another station there.
    const cities = buildCityLookup(cityGroups);
    const tripCities = new Set([...tripIds].map(cities.cityForStation));
    ids = [...tripIds, ...ids.filter((id) => {
      const city = cities.cityForStation(id);
      return !city || !tripCities.has(city);
    })];
    const named = namedStations(
      [...new Set(ids)].flatMap((id) => stationsById.get(id) ?? []), cities, [...stationsById.values()]);
    (m.getSource("station-names") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: named.map(({ station: s, place, routes }) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: {
          name: s.name, place,
          // Where names compete for room, big cities go first.
          importance: (tripIds.has(s.id) ? 1000 : 0) + routes + (s.hub ? 100 : 0) + (s.is_capital ? 40 : 0),
          major: s.hub ?? false, numbered: tripIds.has(s.id),
          main: (s.n_routes ?? 0) >= MAIN_STATION_ROUTES,
          min_zoom: journeyStops || s.id === reach?.origin || tripIds.has(s.id) ? 0 : nameZoom(s),
        },
      })),
    } as never);
  }

  useEffect(syncNames, [
    props.reach, props.maxTrains, props.maxMinutes, props.cityGroups, props.legs,
    stationsById, hidden, busPlaces, journeyStops,
  ]);

  // Only the "reach-lines-selected" layer draws from "reach-lines", and it is
  // always filtered to a single destination id — so build just that one line
  // instead of all ~1,178 (backlog AU).
  function syncSelectedLine() {
    const m = map.current;
    if (!m) return;
    const { reach, selectedDest, byBus, maxTrains, maxMinutes } = propsRef.current;
    const { stationsById, journeyGeometry } = view.current;
    (m.getSource("reach-lines") as maplibregl.GeoJSONSource).setData(
      selectedLineGeoJSON(
        reach, selectedDest, stationsById, maxTrains, maxMinutes, journeyGeometry, byBus) as never);
  }

  useEffect(syncSelectedLine, [
    props.selectedDest, props.byBus, props.reach, props.maxTrains, props.maxMinutes,
    stationsById, journeyGeometry,
  ]);

  function syncTransfers() {
    const m = map.current;
    if (!m) return;
    const { trip, stationsById } = view.current;
    (m.getSource("transfer-points") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: (trip ? transferPoints(trip.j, stationsById) : []).map((coordinates) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates },
        properties: {},
      })),
    } as never);
  }

  useEffect(syncTransfers, [trip, stationsById]);

  // The journeys' own shapes: kept until the trip changes, whatever start is picked.
  const tripPaths = useMemo(
    () => props.legs.map((leg) => journeyPaths(leg.trip.j, stationsById)), [props.legs, stationsById]);
  const tripPathsRef = useRef(tripPaths);
  tripPathsRef.current = tripPaths;

  function syncTrip() {
    const m = map.current;
    if (!m) return;
    const { legs } = propsRef.current;
    (m.getSource("trip-lines") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: legs.flatMap(({ trip }, i) => tripPathsRef.current[i].map((coordinates) => ({
        type: "Feature", geometry: { type: "LineString", coordinates },
        properties: {
          bucket: timeBucket(trip.j.duration_min), frequency_class: trip.d.mode === "bus" ? "bus" : "frequent",
        },
      }))),
    } as never);
    (m.getSource("trip-stops") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: numberedStops().map(({ station, label }) => ({
        type: "Feature", geometry: { type: "Point", coordinates: [station.lon, station.lat] },
        properties: { label },
      })),
    } as never);
  }

  useEffect(syncTrip, [tripPaths, props.legs, props.cityGroups, props.selectedDest, trip]);

  function syncHighlight() {
    const m = map.current;
    if (!m) return;
    const { selectedDest, reach, maxTrains, maxMinutes } = propsRef.current;
    m.setFilter("reach-lines-selected", selectedLineFilter(selectedDest) as never);

    m.setLayoutProperty(
      "station-names", "text-padding", view.current.journeyStops ? TRIP_NAME_SPACE_PX : NAME_SPACE_PX);
    for (const layer of ["hub-sleepers", "hub-rails"]) {
      m.setLayoutProperty(layer, "visibility", reach ? "none" : "visible");
    }
    m.setFilter("origin-dot", selectedLineFilter(reach?.origin ?? null) as never);
    // Null when the filters hide the selected journey: then nothing dims.
    const selectedStationIds = view.current.journeyStops;
    m.setPaintProperty(
      "reach-lines", "line-opacity", baseLineOpacity(selectedStationIds !== null));

    // With a reach shown, unreachable stations fade into the background: the
    // colored reach-dots already mark everything reachable (user calibration
    // 2026-07-11 round 2). Journey selection then dims via the match expression.
    const normalOpacity = selectedStationIds || !reach ? 1 : 0.2;
    for (const [layer, opacity] of [
      ["all-stations", stationOpacityExpression(selectedStationIds, normalOpacity)],
      ["reach-dots", stationOpacityExpression(selectedStationIds, 1.0)],
    ] as const) {
      for (const property of ["circle-opacity", "circle-stroke-opacity"]) {
        m.setPaintProperty(layer, property, ["case", ["get", "main"], 0, opacity] as never);
      }
      m.setPaintProperty(`main-${layer}`, "icon-opacity", opacity as never);
    }
    // capital-stars is the topmost layer, but a 0.4-faded star still loses
    // visually to the full-opacity reach-dot beneath it — so during reach view
    // only UNREACHABLE capitals fade; reachable ones stay lit and cover their dot.
    let starOpacity: ReturnType<typeof stationOpacityExpression> = 1.0;
    if (selectedStationIds) {
      starOpacity = stationOpacityExpression(selectedStationIds, 1.0);
    } else if (reach) {
      const reachableIds = [
        reach.origin, ...shown(reach, maxTrains, maxMinutes).map((x) => x.d.id),
      ];
      starOpacity = stationOpacityExpression(reachableIds, 1.0, 0.4);
    }
    m.setPaintProperty("capital-stars", "icon-opacity", starOpacity as never);
  }

  useEffect(syncHighlight, [
    props.selectedDest, props.reach, props.maxTrains, props.maxMinutes, journeyStops,
  ]);

  const rider = useRef<{ marker: maplibregl.Marker; raf: number } | null>(null);

  function stopRider() {
    if (!rider.current) return;
    cancelAnimationFrame(rider.current.raf);
    rider.current.marker.remove();
    rider.current = null;
  }

  // The start map's pet: the logo train wanders over the tracks, hub by hub. It is set
  // up again whenever data arrives or the theme changes, and goes on where it was.
  const pet = useRef<{ from: string; to: string; ms: number } | null>(null);

  function petTimeline() {
    const { stationsById, tracks: { curves } } = view.current;
    const { from, to } = pet.current!;
    const curve = curves.get(segmentKey(from, to));
    if (!curve) return null;
    const km = distanceKm(stationsById.get(from)!, stationsById.get(to)!);
    return buildRideTimeline(
      [from < to ? curve.fwd : curve.rev], { traverseMs: km / PET_KM_PER_SECOND * 1000, restMs: 0 });
  }

  function nextPetRide(m: maplibregl.Map) {
    const { stationsById, tracks: { petLinks: links } } = view.current;
    if (links.length === 0) return null;
    const bounds = m.getBounds();
    const inView = (id: string) => bounds.contains(stationsById.get(id)!);
    const last = pet.current;
    let from = last?.to;
    if (!from || !links.some((link) => link.includes(from!))) {
      const ids = links.flat();
      const visible = ids.filter(inView);
      const choices = visible.length ? visible : ids;
      from = choices[Math.floor(Math.random() * choices.length)];
    }
    pet.current = { from, to: nextHub(links, from, last?.from ?? null, inView), ms: 0 };
    return petTimeline();
  }

  function syncRider() {
    stopRider();
    const m = map.current;
    if (!m) return;
    const { theme, reach } = propsRef.current;
    const { trip, stationsById, journeyGeometry } = view.current;
    const before = tripPathsRef.current.flat(); // the train rides the whole trip
    const riding = trip !== null || before.length > 0;
    if (reach && !riding) return;
    let timeline = riding
      ? buildRideTimeline(
        [...before, ...(trip ? journeyLegPaths(trip.j, stationsById, journeyGeometry) : [])],
        { traverseMs: TRAVERSE_MS * (propsRef.current.legs.length + (trip ? 1 : 0)) })
      : (pet.current && petTimeline()) ?? nextPetRide(m);
    if (!timeline) return;

    const tokens = themeTokens(theme);
    const el = document.createElement("div");
    el.style.pointerEvents = "none"; // never steal clicks from dots beneath
    // Casing so the mascot lifts off the bright reach line it rides: a soft dark
    // drop on paper, a light glow on deep night (user calibration 2026-07-12).
    el.style.filter = theme === "dark"
      ? "drop-shadow(0 0 3px rgba(255,255,255,0.55))"
      : "drop-shadow(0 1px 2px rgba(0,0,0,0.4))";
    const inner = document.createElement("div");
    inner.innerHTML = trip?.d.mode === "bus"
      ? busRiderSvg(tokens.riderStroke, tokens.riderHollow)
      : riderSvg(tokens.riderStroke, tokens.riderHollow, riding ? undefined : PET_WIDTH_PX);
    el.appendChild(inner);
    const marker = new maplibregl.Marker({
      element: el, rotationAlignment: "map", pitchAlignment: "map",
    });

    // Displayed heading is smoothed frame-to-frame (not just look-ahead in
    // space) to kill any remaining flutter, and the mirror flag carries
    // hysteresis across frames; both are fresh per rider so a new journey
    // never inherits a stale heading.
    let prevBearing: number | null = null;
    let prevMirror = false;
    let lastFrameNow = performance.now();

    function apply(tMs: number, now: number) {
      const s = rideStateAt(timeline!, tMs);
      const dtMs = now - lastFrameNow;
      lastFrameNow = now;
      const bearing = smoothBearing(prevBearing, s.bearingDeg, dtMs);
      prevBearing = bearing;
      const tf = riderTransform(bearing, prevMirror);
      prevMirror = tf.mirror;
      marker.setLngLat([s.lng, s.lat]);
      marker.setRotation(tf.rotateDeg);
      const size = Math.min(1, 2 ** ((m!.getZoom() - START_ZOOM) / 2)); // smaller from afar
      inner.style.transform = `scale(${tf.mirror ? -size : size}, ${size})`;
    }

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      apply(timeline.totalMs - 1, lastFrameNow); // park at the destination, no animation
      marker.addTo(m);
      rider.current = { marker, raf: 0 };
      return;
    }
    apply(riding ? 0 : pet.current!.ms, lastFrameNow);
    marker.addTo(m);
    let rideMs = riding ? 0 : pet.current!.ms;
    const frame = (now: number) => {
      const dtMs = Math.min(now - lastFrameNow, 100); // no jump after a pause in the background
      rideMs += riding ? dtMs : dtMs * 2 ** (START_ZOOM - m.getZoom());
      if (!riding && rideMs >= timeline!.totalMs) {
        timeline = nextPetRide(m) ?? timeline;
        rideMs = 0;
      }
      if (!riding) pet.current!.ms = rideMs;
      apply(rideMs, now);
      if (rider.current) rider.current.raf = requestAnimationFrame(frame);
    };
    rider.current = { marker, raf: requestAnimationFrame(frame) };
  }

  useEffect(syncRider, [trip, tripPaths, props.reach === null, tracks, props.theme, journeyGeometry]);

  const appliedTheme = useRef(props.theme);
  function syncTheme() {
    const m = map.current;
    const { theme } = propsRef.current;
    if (!m || appliedTheme.current === theme) return;
    appliedTheme.current = theme;
    m.setStyle(styleUrl(theme), {
      transformStyle: (prev, next) => mergeCustomStyle(prev, next, theme),
    });
  }

  useEffect(syncTheme, [props.theme]);

  return <div ref={container} style={{ position: "absolute", inset: 0 }} />;
}

/** Exported helper for creating the DOM content of the overlap station popup.
 *  This allows component testing in jsdom without WebGL. */
export function buildOverlapPopupContent(
  choices: StationChoice[],
  armed: "from" | "to",
  cityGroups: CityGroups,
  reach: ReachFile | null,
  maxTrains: MaxTrains,
  maxMinutes: number,
  onSelectCityOrigin: (city: string, memberIds: string[]) => void,
  onStationClick: (pick: FeaturePick) => void,
  closePopup: () => void,
): HTMLDivElement {
  const content = document.createElement("div");
  content.className = "overlap-station-popup";
  content.setAttribute("role", "group");
  content.setAttribute("aria-label", "Choose a station");
  const targeting = armed === "to";
  if (!targeting) {
    // Origin mode keeps city union entries (bug AE: these buttons set the
    // ORIGIN, so they must never render while picking a target).
    const cityChoices = new Map<string, string[]>();
    for (const choice of choices) {
      const city = cityForStation(choice.pick.id, cityGroups);
      if (city) cityChoices.set(city.city, city.memberIds);
    }
    for (const [city, memberIds] of [...cityChoices].sort(([a], [b]) => a.localeCompare(b))) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "overlap-station-popup-city";
      button.textContent = `${city} (all stations)`;
      button.setAttribute("aria-label", `Select all ${city} stations`);
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        closePopup();
        onSelectCityOrigin(city, memberIds);
      });
      content.append(button);
    }
  }
  const ordered: (StationChoice | TargetChoice)[] = targeting
    ? rankTargetChoices(
        choices,
        reachableMinTrains(reach, maxTrains, maxMinutes),
        rawMinTrains(reach)
      )
    : choices;
  for (const choice of ordered) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = choice.name;
    button.setAttribute("aria-label", `Select ${choice.name}`);
    if (targeting && (choice as TargetChoice).minTrains === null) {
      button.classList.add("unreachable");
      button.setAttribute("aria-label",
        `Select ${choice.name} (not reachable with current filters)`);
      const hint = document.createElement("span");
      hint.className = "overlap-unreachable-hint";
      hint.textContent = "not reachable";
      button.append(hint);
    }
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      closePopup();
      onStationClick(choice.pick);
    });
    content.append(button);
  }
  return content;
}
