import { useId } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useThemePreference } from "../theme/themePreference";

const themeChoices = [
  { value: "light", label: "Light mode", detail: "Bright and clear", icon: Sun },
  { value: "dark", label: "Dark mode", detail: "Void Black and cyan", icon: Moon },
  { value: "system", label: "System default", detail: "Follows your device", icon: Monitor },
];

export default function ThemePreferenceControl() {
  const groupId = useId();
  const { preference, setPreference } = useThemePreference();

  return (
    <div className="theme-settings-control" role="group" aria-label="Choose appearance">
      {themeChoices.map(({ value, label, detail, icon: Icon }) => (
        <button
          key={value}
          type="button"
          className={`theme-choice ${preference === value ? "selected" : ""}`}
          aria-pressed={preference === value}
          aria-describedby={`${groupId}-${value}`}
          onClick={() => setPreference(value)}
        >
          <span className="theme-choice-icon"><Icon size={18} aria-hidden="true" /></span>
          <span className="theme-choice-copy">
            <strong>{label}</strong>
            <small id={`${groupId}-${value}`}>{detail}</small>
          </span>
          <span className="theme-choice-indicator" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
