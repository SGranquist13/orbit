import { Row, Select, TextInput, Toggle, save, useSettings } from "./controls";
export function WeeklyDigestSettings() {
  const s = useSettings();
  if (!s) return null;
  return <><Row label="Weekly digest" field="weeklyDigest" description="An inbox report and desktop notification, generated while Orbit is open. Missed reports arrive once on launch."><Toggle label="Weekly digest" checked={s.weeklyDigest ?? false} onChange={v => void save({ weeklyDigest: v })} /></Row><Row label="Digest day" field="weeklyDigestDay"><Select label="Digest day" value={String(s.weeklyDigestDay ?? 1)} options={["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((label, i) => ({ value: String(i), label }))} onChange={v => void save({ weeklyDigestDay: Number(v) })} /></Row><Row label="Digest time" field="weeklyDigestTime" description="Local time. Optional model summary is configured in Settings > Models."><TextInput label="Digest time" type="time" value={s.weeklyDigestTime ?? "09:00"} onCommit={v => void save({ weeklyDigestTime: v })} /></Row></>;
}
