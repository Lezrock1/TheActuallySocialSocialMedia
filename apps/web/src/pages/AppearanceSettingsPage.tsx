import { THEME_BACKGROUND, useThemePreference, useThemeSchedule } from "../lib/theme.js";
import ThemeScheduleSettings from "../components/ThemeScheduleSettings.js";
import SettingsPage from "../components/SettingsPage.js";
import BackgroundSettings from "../components/BackgroundSettings.js";
import PreferenceSwitch from "../components/PreferenceSwitch.js";
import FeedSourceSettings from "../components/FeedSourceSettings.js";
import { UNREAD_FIRST_KEY, useListPreference } from "../lib/listPreferences.js";
import RefreshAppearanceSettings from "../components/RefreshAppearanceSettings.js";

const options = [["light", "Light"], ["dark", "Dark"], ["auto", "Auto"]] as const;

function ThemePreview({ option, selected }: { option: typeof options[number][0]; selected: boolean }) {
  const background = option === "auto"
    ? `linear-gradient(90deg, ${THEME_BACKGROUND.light} 50%, ${THEME_BACKGROUND.dark} 50%)`
    : THEME_BACKGROUND[option];
  const surface = option === "auto"
    ? "linear-gradient(90deg, #fdfcf8 50%, #1d2420 50%)"
    : option === "light" ? "#fdfcf8" : "#1d2420";
  return (
    <span aria-hidden="true" data-selected={selected} style={{ background }}
      className="theme-preview block w-full min-w-0 overflow-hidden rounded-lg border border-[color:var(--surface-border)] p-2">
      <span className="mb-1.5 block h-1 w-2/5 rounded-full bg-[#819388]" />
      <span className="block rounded-md p-1.5" style={{ background: surface }}>
        <span className="mb-1 block h-1 w-3/5 rounded-full bg-[#819388]" />
        <span className="block h-1 w-2/5 rounded-full bg-[#819388]/60" />
      </span>
    </span>
  );
}

export default function AppearanceSettingsPage() {
  const [theme, setTheme] = useThemePreference();
  const [schedule, updateSchedule] = useThemeSchedule();
  const [unreadFirst, setUnreadFirst] = useListPreference(UNREAD_FIRST_KEY);
  const currentOption = schedule.mode === "sun" ? "auto" : theme;

  function chooseAuto() {
    updateSchedule({ mode: "sun" });
    if (schedule.latitude !== null && schedule.longitude !== null) return;
    navigator.geolocation?.getCurrentPosition(
      ({ coords }) => updateSchedule({ latitude: coords.latitude, longitude: coords.longitude }),
      () => undefined,
      { timeout: 10000, maximumAge: 3600000 }
    );
  }

  return (
    <SettingsPage title="Appearance">
      <section aria-labelledby="theme-heading" className="settings-section">
        <h2 id="theme-heading" className="mb-2">Color theme</h2>
        <div role="group" aria-label="Color theme" className="grid grid-cols-3 gap-2 sm:gap-3">
          {options.map(([option, label]) => {
            const selected = currentOption === option;
            return (
              <button key={option} type="button" aria-label={label} aria-pressed={selected}
                className="pressable min-w-0 rounded-lg text-left"
                onClick={() => option === "auto" ? chooseAuto() : setTheme(option)}>
                <ThemePreview option={option} selected={selected} />
                <span className="flex min-h-8 flex-wrap items-center justify-between gap-1 px-1 text-sm font-medium">
                  {label}
                  <span aria-hidden="true" data-selected={selected}
                    className="theme-check grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border border-[color:var(--surface-border)] text-xs text-transparent">✓</span>
                </span>
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-sm leading-5 text-gray-500">Auto uses dark mode from sunset to sunrise. The theme is saved on this device.</p>
      </section>
      <ThemeScheduleSettings />
      <BackgroundSettings />
      <RefreshAppearanceSettings />
      <section aria-labelledby="messages-settings-heading" className="settings-section">
        <h2 id="messages-settings-heading">Messages</h2>
        <PreferenceSwitch label="Unread first" checked={unreadFirst} onChange={setUnreadFirst} />
      </section>
      <FeedSourceSettings />
    </SettingsPage>
  );
}
