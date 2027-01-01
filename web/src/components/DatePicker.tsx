import { useRef } from "react";
import { friendlyDateLabel, localDate, shiftDate } from "../lib/booking";

interface Props { date: string; min: string; onChange: (date: string) => void }

/** The travel date with a day back / forward button; the middle opens the calendar. */
export default function DatePicker({ date, min, onChange }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const label = friendlyDateLabel(date, localDate());
  const openCalendar = () => {
    try {
      input.current?.showPicker();
    } catch {
      input.current?.click();
    }
  };
  return (
    <div className="booking-date-picker">
      <input ref={input} className="booking-date-native" type="date"
             value={date} min={min} tabIndex={-1}
             aria-label="Travel date" onChange={(event) => {
               const picked = event.target.value; // "" when the picker's Clear is used
               if (picked) onChange(picked < min ? min : picked);
             }} />
      <button type="button" className="booking-date-step" aria-label="Previous day"
              disabled={date <= min} onClick={() => onChange(shiftDate(date, -1))}>‹</button>
      <button type="button" className="booking-date-current" onClick={openCalendar}
              aria-label={`Choose travel date, ${label}`}>{label}</button>
      <button type="button" className="booking-date-step" aria-label="Next day"
              onClick={() => onChange(shiftDate(date, 1))}>›</button>
    </div>
  );
}
