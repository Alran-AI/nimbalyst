import Store from "../../utils/privateSettingsStore";
import {ulid} from "ulid";
import {logger} from "../../utils/logger";
import {getReleaseChannel, setAnalyticsEnabled} from "../../utils/store";
import type {BuildType} from "./launchAttribution";

type AnalyticsSettings = {
  analyticsEnabled: boolean;
  analyticsId: string;
  sessionsCreated?: number;
};

export type { BuildType } from './launchAttribution';

/**
 * Product analytics of the desktop app, removed in Alran on the Ottili Platform.
 *
 * The desktop app sent events to PostHog. Alran sends no product analytics: there is no
 * analytics client, `allowedToSendAnalytics()` is always false, and no event leaves the
 * instance. What remains is the install's local identifier (support bundles quote it) and the
 * local session counter, which never leave the machine either.
 */
export class AnalyticsService {
  private static instance: AnalyticsService = new AnalyticsService();

  public static getInstance(): AnalyticsService {
    return this.instance;
  }

  private constructor() {}

  private settingsStore?: Store<AnalyticsSettings>;
  private distinctId?: string;
  private isDevInstallation: boolean = process.env.NODE_ENV?.toLowerCase() === 'development';
  private isOfficialBuild: boolean = process.env.OFFICIAL_BUILD === 'true';

  public init(): void {
    logger.main.info('[Analytics] Product analytics are not part of Alran on the Ottili Platform; nothing is sent');
  }

  /** There is no remote configuration service. */
  public canEvaluateRemoteConfig(): boolean {
    return false;
  }

  /** Analytics cannot be switched on: there is no analytics client. */
  public async optIn(): Promise<void> {
    setAnalyticsEnabled(false);
  }

  public async optOut(): Promise<void> {
    setAnalyticsEnabled(false);
  }

  public setSessionId(_sessionId: string): void {}

  public maybeEmitDailyActive(_now: Date = new Date()): void {}

  public async destroy(): Promise<void> {}

  public allowedToSendAnalytics(): boolean {
    return false;
  }

  public getDistinctId(): string {
    return this.distinctId ??= this.getSettingsStore().get('analyticsId');
  }

  public buildType(): BuildType {
    if (this.isDevInstallation) return 'dev';
    return this.isOfficialBuild ? 'official' : 'local';
  }

  public releaseAttributionForRenderer(): { release_channel: string; build_type: string } {
    let channel = 'unknown';
    try {
      channel = getReleaseChannel() ?? 'unknown';
    } catch {
      // The release channel is informational; an unreadable store leaves it unknown.
    }
    return { release_channel: channel, build_type: this.buildType() };
  }

  /** Lifetime count of agent sessions this install created (local only). */
  public nextSessionOrdinal(): number {
    const store = this.getSettingsStore();
    const ordinal = (store.get('sessionsCreated') ?? 0) + 1;
    store.set('sessionsCreated', ordinal);
    return ordinal;
  }

  private getSettingsStore(): Store<AnalyticsSettings> {
    return this.settingsStore ??= new Store({
      name: 'analytics-settings',
      defaults: {
        analyticsEnabled: false,
        analyticsId: `alran_${ulid()}`
      }
    });
  }
}
