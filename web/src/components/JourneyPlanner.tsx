import { useCallback, useRef, useState } from "react";
import StationField from "./StationField";
import TripDetails from "./TripDetails";
import StopToggle from "./StopToggle";
import TimeSlider from "./TimeSlider";
import MapSwitch from "./MapSwitch";
import TripList, { type TripRow } from "./TripList";
import { api } from "../lib/api";
import type { CityLookup } from "../lib/cities";
import { cityOptions, destOptions, swapEnabled, smallOptions, toEnabled, toFieldOptions } from "../lib/planner";
import type { MaxTrains, ShownEntry } from "../lib/geojson";
import type { CityGroups, Destination, ReachFile, Station } from "../lib/types";
import type { FieldOption } from "../lib/planner";
import type { Theme } from "../lib/theme";
import { sheetStateAfterGesture, type SheetState } from "../lib/mobileLayout";

interface Props {
  reach: ReachFile | null;
  stationsById: Map<string, Station>;
  cities: CityLookup;
  cityGroups: CityGroups;
  originLabel?: string;
  origin?: Station;
  destination?: Station;
  dest?: Destination;
  maxTrains: MaxTrains;
  maxMinutes: number;
  filterMinutes: number; // effective time cap (Infinity at "max") for To results
  armed: "from" | "to"; // which field the next map click fills — always highlighted
  onSetOrigin: (option: FieldOption) => void;
  onClearOrigin: () => void;
  onSetDest: (s: Station) => void;
  onClearDest: () => void;
  onSwap: () => void;
  onArm: (f: "from" | "to") => void;
  onMaxTrains: (v: MaxTrains) => void;
  onMaxMinutes: (v: number) => void;
  theme: Theme;
  bus: boolean | null; // the FlixBus switch; null hides it
  onBus: (show: boolean) => void;
  longDistance: boolean;
  onLongDistance: (show: boolean) => void;
  regional: boolean;
  onRegional: (show: boolean) => void;
  date: string;
  onDate: (date: string) => void; // also the first day of a trip
  trip: TripRow[] | null; // null outside the trip planner
  tripCities: string; // "Berlin → Paris", once the trip has a journey
  onStartTrip: () => void;
  onNights: (index: number, nights: number) => void;
  onRemove: (index: number) => void;
  onShare: () => void;
  onEndTrip: () => void;
  byBus: boolean; // show the bus trip although a train goes there too
  busTrip?: ShownEntry | null; // the bus alternative to the shown train
  onByBus: (byBus: boolean) => void;
  mobile: boolean;
  sheetState: SheetState;
  collapsedSummary: string | null;
  onSheetStateChange: (state: SheetState) => void;
}

export default function JourneyPlanner(props: Props) {
  const {
    reach, stationsById, cities, cityGroups, origin, originLabel, destination, dest,
    maxTrains, maxMinutes, filterMinutes, armed,
  } = props;
  const gestureStartY = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const collapsed = props.mobile && props.sheetState === "collapsed";
  // Set when the collapsed "from → to" line is tapped: expand the sheet and
  // open that field's entry box once it mounts.
  const [pendingEdit, setPendingEdit] = useState<"from" | "to" | null>(null);
  const clearPendingEdit = useCallback(() => setPendingEdit(null), []);

  const openField = (field: "from" | "to") => {
    props.onArm(field);
    setPendingEdit(field);
    props.onSheetStateChange("expanded");
  };
  // Focusing a field while the sheet is minimized: the suggestions have no
  // room under the input there, so expand first.
  const expandIfCollapsed = () => {
    if (collapsed) props.onSheetStateChange("expanded");
  };

  const searchFrom = useCallback(
    (q: string) => api.searchStations(q).then((r) => [
      ...cityOptions(cityGroups, q),
      ...toFieldOptions(r.stations),
      ...smallOptions([...stationsById.values()].filter((s) => s.small), q),
      ...smallOptions([...stationsById.values()].filter((s) => s.only_bus), q),
    ]),
    [cityGroups, stationsById],
  );
  const searchTo = useCallback(
    (q: string) => destOptions(reach, stationsById, q, filterMinutes, cities),
    [reach, stationsById, filterMinutes, cities],
  );

  const filters = (
    <>
      <div className="planner-divider" />
      <StopToggle value={maxTrains} onChange={props.onMaxTrains} />
      <TimeSlider value={maxMinutes} theme={props.theme} onChange={props.onMaxMinutes} />
      <div className="map-switches">
        <MapSwitch label="Long-distance" checked={props.longDistance} onChange={props.onLongDistance} />
        <MapSwitch label="Regional" checked={props.regional} onChange={props.onRegional} />
        {props.bus !== null && (
          <MapSwitch label="FlixBus" className="flixbus" checked={props.bus} onChange={props.onBus} />
        )}
      </div>
      {!props.longDistance && (
        <p className="hint">
          {props.regional
            ? "Regional trains are incomplete: mostly direct ones between big and small stations in Germany."
            : props.bus ? "Only buses are shown." : "Nothing to show: switch on at least one."}
        </p>
      )}
      {!origin && (
        <p className="hint">Tracks join the big cities. Zoom in for all other stations.</p>
      )}
      {props.bus && (
        <p className="hint">
          {origin
            ? "Green dotted lines and green rings: places only a bus reaches within your limits."
            : "Green dots: stops with buses only."}
        </p>
      )}
    </>
  );
  // In a trip the next start is always the last stop: only ask where to go.
  const onTheWay = props.tripCities !== "";

  return (
    <aside className={`panel planner${props.mobile ? ` sheet-${props.sheetState}` : ""}`}>
      {props.mobile && (
        <button
          type="button"
          className="sheet-handle"
          aria-expanded={props.sheetState === "expanded"}
          aria-controls="planner-sheet-content"
          aria-label={props.sheetState === "collapsed" ? "Expand journey planner" : "Collapse journey planner"}
          onPointerDown={(event) => {
            // Keep receiving the drag after the finger leaves the 32px handle.
            event.currentTarget.setPointerCapture(event.pointerId);
            gestureStartY.current = event.clientY;
          }}
          onPointerCancel={() => { gestureStartY.current = null; }}
          onPointerUp={(event) => {
            if (gestureStartY.current === null) return;
            props.onSheetStateChange(
              sheetStateAfterGesture(props.sheetState, gestureStartY.current, event.clientY),
            );
            gestureStartY.current = null;
            suppressClick.current = true;
          }}
          onClick={() => {
            if (suppressClick.current) {
              suppressClick.current = false;
              return;
            }
            props.onSheetStateChange(props.sheetState === "collapsed" ? "expanded" : "collapsed");
          }}
        >
          <span className="sheet-handle-capsule" aria-hidden="true">
            <span className="sheet-handle-pill" />
          </span>
        </button>
      )}
      {!origin && (
        <p className="intro">
          <strong>{props.trip ? "Where does your trip start?" : "How far can you get by train?"}</strong>
          Pick a starting station, here or on the map.
        </p>
      )}
      {/* Minimized with a full journey chosen: the fields make no sense — show
          "from → to" instead (expanded keeps the normal fields). */}
      {collapsed && origin && destination ? (
        <p className="sheet-route" title={`${originLabel ?? origin.name} → ${destination.name}`}>
          <button type="button" className="sheet-route-part" onClick={() => openField("from")}>
            {originLabel ?? origin.name}
          </button>
          <span className="sheet-route-arrow" aria-hidden="true">→</span>
          <button type="button" className="sheet-route-part" onClick={() => openField("to")}>
            {destination.name}
          </button>
        </p>
      ) : (
      <div className="planner-fields">
        {!onTheWay && (
          <>
            <span className="fields-gutter" aria-hidden="true" hidden={collapsed} />
            <StationField
              label="From"
              placeholder={props.mobile ? "From" : "From: city or station"}
              armed={armed === "from"}
              value={originLabel ?? origin?.name ?? ""}
              search={searchFrom}
              onPick={props.onSetOrigin}
              onClear={props.onClearOrigin}
              onFocusField={() => {
                props.onArm("from");
                expandIfCollapsed();
              }}
              autoEdit={pendingEdit === "from"}
              onAutoEditDone={clearPendingEdit}
            />
            <button className="swap-btn" onClick={props.onSwap}
                    disabled={!swapEnabled(!!origin, !!destination?.has_reach)}
                    aria-label="Swap From and To" hidden={collapsed}>⇄</button>
          </>
        )}
        <StationField
          label="To"
          placeholder={onTheWay ? `Next stop from ${originLabel ?? origin?.name}` : props.mobile ? "To" : origin ? "To: station, or pick on the map" : "To: pick a start first"}
          disabled={!toEnabled(!!origin)}
          armed={armed === "to"}
          value={destination?.name ?? ""}
          search={searchTo}
          onPick={(option) => {
            if (option.kind === "station") props.onSetDest(option.station);
          }}
          onClear={props.onClearDest}
          onFocusField={() => {
            props.onArm("to");
            expandIfCollapsed();
          }}
          autoEdit={pendingEdit === "to"}
          onAutoEditDone={clearPendingEdit}
        />
      </div>
      )}

      {collapsed && props.collapsedSummary && (
        <div className="sheet-context">
          <p role="status">{props.collapsedSummary}</p>
          <button type="button" onClick={() => props.onSheetStateChange("expanded")}>
            Tickets
          </button>
        </div>
      )}

      {collapsed && onTheWay && (
        <div className="sheet-context trip-context">
          <p>{props.tripCities}</p>
          <button type="button" onClick={() => props.onSheetStateChange("expanded")}>My trip</button>
        </div>
      )}

      <div id="planner-sheet-content" hidden={collapsed}>
        {props.trip ? (
          <>
            <details className="trip-filters"><summary>Filters</summary>{filters}</details>
            <TripList rows={props.trip} stationsById={stationsById} onStartDate={props.onDate}
                      onNights={props.onNights} onRemove={props.onRemove}
                      onShare={props.onShare} onEndTrip={props.onEndTrip} />
          </>
        ) : (
          <>
            {filters}
            <button type="button" className="start-trip" onClick={props.onStartTrip}>
              Plan a trip with several stops
            </button>
          </>
        )}

        {!props.trip && origin && destination && dest && (
          <>
          <div className="planner-divider" />
          <TripDetails origin={origin} destination={destination} dest={dest}
                       maxTrains={maxTrains} maxMinutes={filterMinutes}
                       stationsById={stationsById}
                       byBus={props.byBus} busTrip={props.busTrip} onByBus={props.onByBus}
                       date={props.date} onDate={props.onDate} />
          </>
        )}
      </div>

    </aside>
  );
}
