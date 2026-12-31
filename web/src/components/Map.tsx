import maplibregl from "maplibre-gl";
import { useEffect, useMemo, useRef } from "react";
import {
  destinationsGeoJSON, journeyStopIds, segmentsGeoJSON, selectedLineGeoJSON, shown, bestJourney, journeyLegPaths,
  transferPoints, type MaxTrains,
} from "../lib/geojson";
import { buildRideTimeline, rideStateAt, riderTransform, smoothBearing } from "../lib/ride";
import { riderSvg } from "../lib/ridersvg";
import { bucketColorExpression, themeTokens } from "../lib/colors";
import { mergeCustomStyle } from "../lib/themeswap";
import type { Theme } from "../lib/theme";
import { cityForStation } from "../lib/cities";
import { baseLineOpacity, selectedLineFilter, stationOpacityExpression } from "../lib/highlight";
import type { FeaturePick } from "../lib/pickfeature";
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
  lineWidthExpression,
  starSizeExpression,
  drawStarIcon,
  drawStopSignIcon,
} from "../lib/dots";
import { hiddenStations, overviewReach, type HiddenStations } from "../lib/smallStations";
import { smoothedLookupFor } from "../lib/smoothPaths";
import { styleUrl } from "../lib/mapstyle";
import { sheetBottomInsetPx, type SheetState } from "../lib/mobileLayout";
import type { CityGroups, ReachFile, Station } from "../lib/types";

const CLICK_LAYERS = ["reach-dots", "capital-stars", "all-stations"];
const CLICK_TOLERANCE_PX = 6;

const EMPTY = { type: "FeatureCollection", features: [] } as const;
/**
 * Data credits: one per timetable source in feeds.toml (keep in step with that
 * file), plus the Trainline station list used for booking ids.
 */
const DATA_ATTRIBUTION =
  "Timetable data: DELFI e.V. via GTFS.DE, CC BY 4.0 (modified) · SNCF · ÖBB · SBB · NS · Rejseplanen · FlixTrain · " +
  "CP – Comboios de Portugal · Trenitalia · Renfe · PKP PLK · " +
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

/** Small stations wait for their zoom level; everything else is always there. */
const ZOOM_FILTER = [">=", ["zoom"], ["get", "min_zoom"]] as never;

function stationPoints(stations: Station[], pinned = new Set<string | null | undefined>()) {
  return {
    type: "FeatureCollection",
    features: stations.map((s) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      properties: {
        id: s.id, name: s.name, n_routes: s.n_routes ?? 0,
        min_zoom: pinned.has(s.id) ? 0 : s.min_zoom ?? 0,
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
  theme: Theme;
  smallStations: boolean;
  cityGroups: CityGroups;
  armed: "from" | "to";
  onStationClick: (pick: FeaturePick) => void;
  onSelectCityOrigin: (city: string, memberIds: string[]) => void;
  onEmptyClick: () => void;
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

  const { stations, reach, smallStations, selectedDest, maxTrains, maxMinutes } = props;
  const stationsById = useMemo(() => new Map(stations.map((s) => [s.id, s])), [stations]);
  const hidden = useMemo<HiddenStations>(
    () => (smallStations ? new Map() : hiddenStations(stations)), [stations, smallStations]);
  // The base lines are drawn from a copy without the hidden stations; the
  // selected line and the mascot always follow the journey's real stops.
  // Regional trains to thousands of small stations get no base line either.
  const mainReach = useMemo(() => reach && {
    ...reach, destinations: reach.destinations.filter((d) => !stationsById.get(d.id)?.small),
  }, [reach, stationsById]);
  const overview = useMemo(
    () => mainReach && overviewReach(mainReach, hidden, stationsById),
    [mainReach, hidden, stationsById]);
  const overviewGeometry = useMemo(
    () => overview && smoothedLookupFor(overview, stationsById), [overview, stationsById]);
  const journey = useMemo(() => {
    const dest = reach?.destinations.find((d) => d.id === selectedDest);
    return dest ? bestJourney(dest, maxTrains, maxMinutes) : null;
  }, [reach, selectedDest, maxTrains, maxMinutes]);
  // Curves always come from the full reach file: the filters hide lines but
  // never reshape them. The real stops are only needed once a line is selected.
  const journeyGeometry = useMemo(
    () => mainReach && selectedDest ? smoothedLookupFor(mainReach, stationsById) : null,
    [mainReach, selectedDest, stationsById]);
  const journeyStops = useMemo(() => journey && journeyStopIds(journey), [journey]);
  const view = useRef({ stationsById, hidden, overview, overviewGeometry, journeyStops, journeyGeometry });
  view.current = { stationsById, hidden, overview, overviewGeometry, journeyStops, journeyGeometry };

  useEffect(() => {
    const coveragePromise = api.getCoverage();
    const m = new maplibregl.Map({
      container: container.current!,
      style: styleUrl(props.theme),
      center: [8, 50],
      zoom: 4.5,
      // Attribution is added below as CollapsedAttributionControl: always the
      // compact ⓘ button, never auto-expanded; the timetable credits
      // (condition of use, see below) stay one tap away.
      attributionControl: false,
    });
    m.addControl(new CollapsedAttributionControl({
      compact: true,
      customAttribution: '<a href="/legal.html">Legal</a> · <a href="/privacy.html">Privacy</a>',
    }));
    m.on("load", () => {
      const tokens = themeTokens(propsRef.current.theme);
      const bucketColor = bucketColorExpression(propsRef.current.theme);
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
      m.addSource("capitals", { type: "geojson", data: EMPTY as never });
      m.addLayer({
        id: "coverage-veil",
        type: "fill",
        source: "coverage",
        paint: {
          "fill-color": tokens.veil,
          "fill-opacity": ["match", ["get", "tier"], "light", 0.08, 0.16] as never,
        },
      });
      // Base layer draws deduped physical segments (backlog X): a shared trunk
      // is one feature, not one per destination. The selected layer keeps full
      // per-destination lines from "reach-lines" so its filter-by-id still works.
      m.addLayer({
        id: "reach-lines", type: "line", source: "reach-segments",
        layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "weight"] },
        paint: {
          "line-color": bucketColor as never,
          "line-width": lineWidthExpression(),
          "line-opacity": baseLineOpacity(false),
          // Dash patterns must be ["literal", …]: a bare array reads as an
          // expression, and MapLibre rejects the whole layer at addLayer time.
          "line-dasharray": ["case", ["==", ["get", "frequency_class"], "infrequent"],
            ["literal", [1.2, 1.8]], ["literal", [1, 0.01]]] as never,
        },
      });
      m.addLayer({
        id: "reach-lines-selected", type: "line", source: "reach-lines",
        layout: { "line-cap": "round", "line-join": "round" },
        filter: selectedLineFilter(null) as never,
        paint: {
          "line-color": bucketColor as never,
          "line-width": 6.5,
          "line-opacity": 1,
          // Dash patterns must be ["literal", …]: a bare array reads as an
          // expression, and MapLibre rejects the whole layer at addLayer time.
          "line-dasharray": ["case", ["==", ["get", "frequency_class"], "infrequent"],
            ["literal", [1.2, 1.8]], ["literal", [1, 0.01]]] as never,
        },
      });
      m.addLayer({
        id: "all-stations", type: "circle", source: "all-stations", filter: ZOOM_FILTER,
        paint: {
          "circle-radius": dotRadiusExpression(),
          "circle-color": tokens.stationDot, "circle-opacity": 0.6,
        },
      });
      m.addLayer({
        id: "reach-dots", type: "circle", source: "reach-dots", filter: ZOOM_FILTER,
        layout: { "circle-sort-key": ["get", "n_routes"] }, // hubs on top
        paint: {
          "circle-radius": reachDotRadiusExpression(), "circle-color": bucketColor as never,
          "circle-stroke-width": dotStrokeWidthExpression(),
          "circle-stroke-color": tokens.reachDotStroke,
        },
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
        if (e.id === "stop-sign-icon") m.addImage(e.id, drawStopSignIcon(44), { pixelRatio: 2 });
      });
      m.addImage("star-icon", drawStarIcon(44), { pixelRatio: 2 });
      m.addLayer({
        id: "capital-stars", type: "symbol", source: "capitals",
        layout: {
          "icon-image": "star-icon",
          "icon-size": starSizeExpression() as never,
          "icon-allow-overlap": true,
        },
      });
      // Transfer stop-signs are the TOPMOST layer: an interchange marker must
      // sit ON TOP of (and effectively replace) the station dot / capital star
      // at that same coordinate, or it is hidden beneath them.
      m.addImage("stop-sign-icon", drawStopSignIcon(44), { pixelRatio: 2 });
      m.addLayer({
        id: "transfer-points", type: "symbol", source: "transfer-points",
        layout: {
          "icon-image": "stop-sign-icon",
          "icon-size": 0.7, // TUNING POINT: ~15px stop sign, calibrate on the real map
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
      m.on("click", (e) => {
        removeCityPopup();
        const hits = m.queryRenderedFeatures([
          [e.point.x - CLICK_TOLERANCE_PX, e.point.y - CLICK_TOLERANCE_PX],
          [e.point.x + CLICK_TOLERANCE_PX, e.point.y + CLICK_TOLERANCE_PX],
        ], { layers: CLICK_LAYERS })
          .map((f) => ({ layer: f.layer.id, id: f.properties!.id as string }));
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
      coveragePromise
        .then((fc) =>
          (m.getSource("coverage") as maplibregl.GeoJSONSource).setData(fc as never),
        )
        .catch(() => {
          // Veil is decorative; a missing coverage.json (404) just means no veil.
        });
      // Every sync* runs here: their effects no-op while map.current is null,
      // and props that already arrived (stations resolve before remote tiles
      // on a warm cache) never re-fire those effects after load.
      syncData();
      syncReachDots();
      syncStations();
      syncCapitals();
      syncSelectedLine();
      syncHighlight();
      syncTransfers();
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
    const { stationsById, overview, overviewGeometry } = view.current;
    (m.getSource("reach-segments") as maplibregl.GeoJSONSource).setData((overview
      ? segmentsGeoJSON(shown(overview, maxTrains, maxMinutes), stationsById, overviewGeometry)
      : EMPTY) as never);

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

  useEffect(syncData, [overview, overviewGeometry, props.maxTrains, props.maxMinutes]);

  function syncReachDots() {
    const m = map.current;
    if (!m) return;
    const { reach, maxTrains, maxMinutes } = propsRef.current;
    const { stationsById, hidden, journeyStops } = view.current;
    const dots = reach ? shown(reach, maxTrains, maxMinutes)
      .filter(({ d }) => !hidden.has(d.id) || journeyStops?.includes(d.id)) : [];
    (m.getSource("reach-dots") as maplibregl.GeoJSONSource).setData(
      destinationsGeoJSON(dots, stationsById, journeyStops ?? []) as never);
  }

  useEffect(syncReachDots, [
    props.reach, props.maxTrains, props.maxMinutes, stationsById, hidden, journeyStops,
  ]);

  // Independent of the slider: no re-tile on every maxTrains/maxMinutes tick
  // (backlog AU).
  function syncStations() {
    const m = map.current;
    if (!m) return;
    const { stations, reach, selectedDest } = propsRef.current;
    const { hidden, journeyStops } = view.current;
    const pinned = new Set([reach?.origin, selectedDest, ...(journeyStops ?? [])]);
    (m.getSource("all-stations") as maplibregl.GeoJSONSource).setData(stationPoints(
      stations.filter((s) =>
        pinned.has(s.id) || (s.has_reach && !s.is_capital && !hidden.has(s.id))), pinned) as never);
  }

  useEffect(syncStations, [
    props.stations, props.reach, props.selectedDest, hidden, journeyStops,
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

  // Only the "reach-lines-selected" layer draws from "reach-lines", and it is
  // always filtered to a single destination id — so build just that one line
  // instead of all ~1,178 (backlog AU).
  function syncSelectedLine() {
    const m = map.current;
    if (!m) return;
    const { reach, selectedDest, maxTrains, maxMinutes } = propsRef.current;
    const { stationsById, journeyGeometry } = view.current;
    (m.getSource("reach-lines") as maplibregl.GeoJSONSource).setData(
      selectedLineGeoJSON(
        reach, selectedDest, stationsById, maxTrains, maxMinutes, journeyGeometry) as never);
  }

  useEffect(syncSelectedLine, [
    props.selectedDest, props.reach, props.maxTrains, props.maxMinutes,
    stationsById, journeyGeometry,
  ]);

  function syncTransfers() {
    const m = map.current;
    if (!m) return;
    const { selectedDest, reach, maxTrains, maxMinutes, stations } = propsRef.current;
    const source = m.getSource("transfer-points") as maplibregl.GeoJSONSource;
    if (!reach || !selectedDest) {
      source.setData(EMPTY as never);
      return;
    }
    const destination = reach.destinations.find((d) => d.id === selectedDest);
    const journey = destination ? bestJourney(destination, maxTrains) : null;
    if (!journey || journey.duration_min > maxMinutes) {
      source.setData(EMPTY as never);
      return;
    }
    const stationsById = new Map(stations.map((station) => [station.id, station]));
    source.setData({
      type: "FeatureCollection",
      features: transferPoints(journey, stationsById).map((coordinates) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates },
        properties: {},
      })),
    } as never);
  }

  useEffect(syncTransfers, [
    props.selectedDest, props.reach, props.maxTrains, props.maxMinutes, props.stations,
  ]);

  function syncHighlight() {
    const m = map.current;
    if (!m) return;
    const { selectedDest, reach, maxTrains, maxMinutes } = propsRef.current;
    m.setFilter("reach-lines-selected", selectedLineFilter(selectedDest) as never);

    m.setFilter("origin-dot", selectedLineFilter(reach?.origin ?? null) as never);
    // Null when the filters hide the selected journey: then nothing dims.
    const selectedStationIds = view.current.journeyStops;
    m.setPaintProperty(
      "reach-lines", "line-opacity", baseLineOpacity(selectedStationIds !== null));

    // With a reach shown, unreachable stations fade into the background: the
    // colored reach-dots already mark everything reachable (user calibration
    // 2026-07-11 round 2). Journey selection then dims via the match expression.
    const normalOpacity = selectedStationIds || !reach ? 0.6 : 0.2;
    m.setPaintProperty("all-stations", "circle-opacity",
      stationOpacityExpression(selectedStationIds, normalOpacity) as never);
    for (const property of ["circle-opacity", "circle-stroke-opacity"]) {
      m.setPaintProperty(
        "reach-dots", property, stationOpacityExpression(selectedStationIds, 1.0) as never);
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

  function syncRider() {
    stopRider();
    const m = map.current;
    if (!m) return;
    const { reach, selectedDest, maxTrains, maxMinutes, theme } = propsRef.current;
    const { stationsById, journeyGeometry } = view.current;
    if (!reach || !selectedDest) return;
    const dest = reach.destinations.find((d) => d.id === selectedDest);
    const journey = dest ? bestJourney(dest, maxTrains) : null;
    // Mirror shown()'s cutoff: no rider for a journey the line layer won't draw.
    if (!journey || journey.duration_min > maxMinutes) return;
    const timeline = buildRideTimeline(journeyLegPaths(journey, stationsById, journeyGeometry));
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
    inner.innerHTML = riderSvg(tokens.riderStroke, tokens.riderHollow);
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
      inner.style.transform = tf.mirror ? "scaleX(-1)" : "";
    }

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      apply(timeline.totalMs - 1, lastFrameNow); // park at the destination, no animation
      marker.addTo(m);
      rider.current = { marker, raf: 0 };
      return;
    }
    apply(0, lastFrameNow);
    marker.addTo(m);
    const start = performance.now();
    const frame = (now: number) => {
      apply(now - start, now);
      if (rider.current) rider.current.raf = requestAnimationFrame(frame);
    };
    rider.current = { marker, raf: requestAnimationFrame(frame) };
  }

  useEffect(syncRider, [
    props.selectedDest, props.reach, props.maxTrains, props.maxMinutes,
    stationsById, props.theme, journeyGeometry,
  ]);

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
