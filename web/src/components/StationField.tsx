import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { keyNav } from "../lib/keynav";
import type { FieldOption, StationFieldOption } from "../lib/planner";

const countryLabel = (o: StationFieldOption) =>
  o.byBus ? `${o.station.country} · by bus` : o.station.country;

interface Props {
  label: string; // accessible name, e.g. "From"
  placeholder: string;
  disabled?: boolean;
  hidden?: boolean;
  armed?: boolean; // this is the armed field — the next map click fills it
  value: string; // selected station name, or "" when none
  search: (q: string) => FieldOption[] | Promise<FieldOption[]>;
  onPick: (option: FieldOption) => void;
  onClear: () => void;
  onFocusField: () => void;
  autoEdit?: boolean; // parent wants the entry box opened (e.g. tapped collapsed route line)
  onAutoEditDone?: () => void;
}

export default function StationField(
  { label, placeholder, disabled, hidden, armed, value, search, onPick, onClear, onFocusField,
    autoEdit, onAutoEditDone }: Props,
) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<FieldOption[]>([]);
  const [active, setActive] = useState(-1);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState(""); // shown instead of results
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  // The keyboard/selection index only walks the selectable (enabled) options.
  const selectable = results.filter((o) => !o.disabled);

  // When the parent supplies a new selected value (e.g. filled by a map click),
  // drop back to the chip display.
  useLayoutEffect(() => {
    setEditing(false);
    setQ("");
  }, [value]);

  useEffect(() => {
    setActive(-1);
    setMessage("");
    if (!editing || q.trim().length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const r = await search(q);
        if (cancelled) return;
        setResults(r);
        if (r.length === 0) setMessage("No station found");
      } catch {
        if (cancelled) return;
        setResults([]);
        setMessage("Search failed. Please try again.");
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [q, editing, search]);

  useLayoutEffect(() => {
    if (!autoEdit || disabled) return;
    setEditing(true);
    setQ("");
    onAutoEditDone?.();
  }, [autoEdit, disabled, onAutoEditDone]);

  // Focus within the tap itself: iOS opens the keyboard only then.
  useLayoutEffect(() => {
    if (editing) inputRef.current?.focus({ preventScroll: true });
  }, [editing]);

  function beginEdit() {
    if (disabled) return;
    onFocusField();
    setEditing(true);
    setQ("");
  }

  function pick(option: FieldOption) {
    onPick(option);
    setEditing(false);
    setQ("");
    setResults([]);
    setActive(-1);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const r = keyNav(e.key, { index: active, count: selectable.length });
    if (r.type === "pass") return;
    e.preventDefault();
    if (r.type === "move") {
      setActive(r.index);
      document.getElementById(`${listId}-${r.index}`)?.scrollIntoView({ block: "nearest" });
    } else if (r.type === "select") pick(selectable[r.index]);
    else {
      setResults([]);
      setActive(-1);
      setEditing(false);
    }
  }

  if (value && !editing) {
    return (
      <div className={`station-field filled${armed ? " active" : ""}`} hidden={hidden}
           role="group" aria-label={label}>
        <button className="field-value" onClick={beginEdit} disabled={disabled}>{value}</button>
        <button className="field-clear" onClick={onClear} aria-label={`Clear ${label}`}>×</button>
      </div>
    );
  }

  // Walk results, inserting group headers on change and mapping enabled rows to
  // their index within `selectable` for the active highlight.
  let prevGroup: string | null = null;
  let selIndex = -1;
  return (
    <div
      className={`station-field${armed ? " active" : ""}`}
      hidden={hidden}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setEditing(false);
      }}
    >
      <input
        ref={inputRef}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={results.length > 0}
        aria-controls={listId}
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        placeholder={placeholder}
        disabled={disabled}
        value={q}
        onFocus={() => {
          onFocusField();
          setEditing(true);
        }}
        onChange={(e) => {
          setQ(e.target.value);
          setEditing(true); // typing reopens the list after Escape
        }}
        onKeyDown={onKeyDown}
      />
      {results.length > 0 && (
        // preventDefault keeps the input focused while clicking or scrolling the list
        <ul id={listId} role="listbox" aria-label={`${label} suggestions`}
            onMouseDown={(e) => e.preventDefault()}>
          {results.map((o) => {
            const header = o.group && o.group !== prevGroup
              ? <li key={`h-${o.group}`} className="group-header" aria-hidden="true">{o.group}</li>
              : null;
            prevGroup = o.group || prevGroup;
            const key = o.kind === "city" ? `city-${o.city}` : o.station.id;
            if (o.disabled) {
              return (
                <Fragment key={key}>
                  {header}
                  <li className="opt-row disabled" role="option" aria-disabled="true"
                      aria-selected={false}
                      aria-label={`${o.station.name}, ${countryLabel(o)}, ${o.group}`}>
                    {o.station.name} <span className="country">{countryLabel(o)}</span>
                  </li>
                </Fragment>
              );
            }
            selIndex += 1;
            const i = selIndex;
            return (
              <Fragment key={key}>
                {header}
                <li className={`opt-row${i === active ? " active" : ""}`} role="presentation">
                  <button
                    type="button"
                    role="option"
                    id={`${listId}-${i}`}
                    aria-selected={i === active}
                    aria-label={[
                      ...(o.kind === "city" ? [o.label] : [o.station.name, countryLabel(o)]),
                      ...(o.group ? [o.group] : []), // the visible group header is aria-hidden
                    ].join(", ")}
                    tabIndex={-1}
                    onClick={() => pick(o)}
                    onMouseEnter={() => setActive(i)}
                  >
                    {o.kind === "city"
                      ? o.label
                      : <>{o.station.name} <span className="country">{countryLabel(o)}</span></>}
                  </button>
                </li>
              </Fragment>
            );
          })}
        </ul>
      )}
      {message && <p className="field-message" role="status">{message}</p>}
    </div>
  );
}
