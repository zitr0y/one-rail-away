/** Off: the map leaves out small stops near bigger stations. */
export default function SmallStationsSwitch(props: {
  checked: boolean; onChange: (show: boolean) => void;
}) {
  return (
    <label className="small-stations-switch">
      <input type="checkbox" role="switch" checked={props.checked}
             onChange={(e) => props.onChange(e.target.checked)} />
      Small stations
    </label>
  );
}
