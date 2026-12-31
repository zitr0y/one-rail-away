/** A labelled on/off switch for something extra on the map. */
export default function MapSwitch(props: {
  label: string; checked: boolean; onChange: (show: boolean) => void;
}) {
  return (
    <label className="map-switch">
      <input type="checkbox" role="switch" checked={props.checked}
             onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  );
}
