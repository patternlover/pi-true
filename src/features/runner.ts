/**
 * Feature runner: starts what the preferences enable, isolates what this pi
 * cannot support, and applies a toggle immediately (stop/start plus the
 * preferences file). One feature failing never takes the others down.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Host } from "../host.ts";
import type { FeatureName } from "../settings.ts";
import type { Feature } from "./types.ts";

export interface FeatureState {
  active: boolean;
  /** Members of this pi the feature needs and does not find. */
  missing: string[];
  /** Why start() failed, when it did. */
  error?: string;
}

const OFF: FeatureState = { active: false, missing: [] };

export function unsupportedMessage(name: string, missing: string[], version: string): string {
  return `${name} not supported on pi ${version}: missing ${missing.join(", ")}`;
}

export class FeatureRunner {
  readonly states = new Map<FeatureName, FeatureState>();

  readonly features: Feature[];
  readonly host: Host;

  constructor(features: Feature[], host: Host) {
    this.features = features;
    this.host = host;
  }

  state(name: FeatureName): FeatureState {
    return this.states.get(name) ?? OFF;
  }

  /** Start every feature the preferences enable, in FEATURES order. */
  async startAll(enabled: Record<FeatureName, boolean>, ctx: ExtensionContext): Promise<void> {
    for (const feature of this.features) {
      if (enabled[feature.name]) await this.startFeature(feature, ctx);
      else this.states.set(feature.name, { ...OFF });
    }
  }

  /**
   * Turn one feature on or off: apply now, then persist the preference (not
   * the outcome: a feature this pi cannot support stays wanted, so a later pi
   * release turns it on again without the user repeating the choice).
   */
  async setEnabled(name: FeatureName, on: boolean, ctx: ExtensionContext): Promise<FeatureState> {
    const feature = this.features.find((f) => f.name === name);
    if (!feature) return OFF;
    const state = on
      ? this.state(name).active
        ? this.state(name)
        : await this.startFeature(feature, ctx)
      : this.stopFeature(feature);
    this.host.settings.features[name] = on;
    this.host.save();
    return state;
  }

  /** One warning per failed feature; the others keep running. */
  private async startFeature(feature: Feature, ctx: ExtensionContext): Promise<FeatureState> {
    let missing: string[];
    try {
      missing = feature.probe();
    } catch (error) {
      missing = [message(error)];
    }
    if (missing.length > 0) {
      const state: FeatureState = { active: false, missing };
      this.states.set(feature.name, state);
      this.host.warn(unsupportedMessage(feature.name, missing, this.host.version));
      return state;
    }
    try {
      await feature.start(this.host, ctx);
    } catch (error) {
      const state: FeatureState = { active: false, missing: [], error: message(error) };
      this.states.set(feature.name, state);
      this.host.warn(`${feature.name} failed to start (${state.error}), left off`);
      return state;
    }
    const state: FeatureState = { active: true, missing: [] };
    this.states.set(feature.name, state);
    return state;
  }

  private stopFeature(feature: Feature): FeatureState {
    const previous = this.state(feature.name);
    if (previous.active) {
      try {
        feature.stop(this.host);
      } catch {
        // stopping is best effort: the feature is off either way
      }
    }
    // What the probe found survives an off toggle: the menu still says why.
    const state: FeatureState = { active: false, missing: previous.missing };
    this.states.set(feature.name, state);
    return state;
  }

  /** Shutdown: stop every running feature, releasing what it took. */
  stopAll(): void {
    for (const feature of this.features) {
      if (!this.state(feature.name).active) continue;
      try {
        feature.stop(this.host);
      } catch {
        // shutting down: nothing left to report to
      }
      this.states.set(feature.name, { active: false, missing: [] });
    }
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
