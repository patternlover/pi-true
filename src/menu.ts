/**
 * `/true`: the only UI of this package. A SettingsList with one row per
 * feature (on/off); the description of the selected row says whether the
 * feature is active, off, or unsupported on this pi and why. Toggling applies
 * immediately (stop/start) and is written to the preferences file.
 */
import { getSettingsListTheme, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container, type SettingItem, SettingsList, Text } from "@earendil-works/pi-tui";
import type { FeatureRunner } from "./features/runner.ts";
import type { Feature } from "./features/types.ts";
import { PI_TRUE_VERSION } from "./host.ts";

export const MENU_TITLE = "pi-true";

/**
 * `active` / `active (<note>)` / `off` / `not supported on pi <version>:
 * missing <members>`. The note is feature-specific runtime detail: copy in
 * regular mode says which clipboard watcher is running, or why none is.
 */
export function featureStatus(feature: Feature, runner: FeatureRunner, wanted: boolean): string {
  // The user's choice comes first: a feature turned off on purpose is just off,
  // whatever it found when it last ran.
  if (!wanted) return "off";
  const state = runner.state(feature.name);
  if (state.missing.length > 0) {
    return `not supported on pi ${runner.host.version}: missing ${state.missing.join(", ")}`;
  }
  if (state.error) return `off: ${state.error}`;
  if (!state.active) return "off";
  const note = feature.note?.();
  return note ? `active (${note})` : "active";
}

function settingItem(feature: Feature, runner: FeatureRunner): SettingItem {
  const wanted = runner.host.settings.features[feature.name] === true;
  return {
    id: feature.name,
    label: feature.title,
    currentValue: wanted ? "on" : "off",
    values: ["on", "off"],
    description: featureStatus(feature, runner, wanted),
  };
}

/** Open the settings menu on `ctx`; resolves when the user closes it. */
export async function openMenu(ctx: ExtensionContext, runner: FeatureRunner): Promise<void> {
  const host = runner.host;
  await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
    const items = runner.features.map((feature) => settingItem(feature, runner));
    const reload = () => {
      for (const feature of runner.features) {
        const item = items.find((candidate) => candidate.id === feature.name);
        if (!item) continue;
        const wanted = host.settings.features[feature.name] === true;
        item.currentValue = wanted ? "on" : "off";
        item.description = featureStatus(feature, runner, wanted);
      }
      tui.requestRender();
    };

    const list = new SettingsList(
      items,
      items.length + 1,
      getSettingsListTheme(),
      (id, value) => {
        const feature = runner.features.find((candidate) => candidate.name === id);
        if (!feature) return;
        void runner.setEnabled(feature.name, value === "on", ctx).finally(reload);
      },
      () => done(),
    );

    const container = new Container();
    container.addChild(new Text(theme.fg("accent", theme.bold(MENU_TITLE)), 1, 0));
    container.addChild(list);
    container.addChild(new Text(theme.fg("dim", `pi ${host.version} · pi-true ${PI_TRUE_VERSION} · open with option+, or /true`), 1, 0));

    return {
      // PageUp/PageDown page the list instead of scrolling the transcript.
      capturesViewportInput: list.capturesViewportInput,
      render: (width: number) => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: (data: string) => {
        list.handleInput?.(data);
        tui.requestRender();
      },
    };
  });
}
