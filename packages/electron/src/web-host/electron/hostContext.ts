/**
 * State shared by the Node `electron` replacement and the Alran host instance that runs the real
 * main process (`src/main/bootstrap.ts`).
 *
 * One instance serves exactly one member. A browser tab is a window: when a tab connects it is
 * bound to a `BrowserWindow` the main process created (or asks the main process for one), and
 * that window's `webContents.send` goes to the tab.
 */
import { EventEmitter } from 'node:events';

export interface TabLink {
  /** Push one frame to the tab. */
  push(channel: string, args: unknown[]): void;
  /** Host-level request to the tab (open a URL, show a notification, write the clipboard). */
  command(name: string, payload: unknown): void;
  readonly id: string;
}

export interface HostIdentity {
  subjectId: string;
  companyId: string;
  displayName: string | null;
}

export interface HostPaths {
  /** Electron `userData`: the instance's own state (settings store, database, logs). */
  userData: string;
  /** The member's home inside the sandbox. */
  home: string;
  temp: string;
  /** packages/electron (read-only): out/, resources/. */
  appPath: string;
}

export interface BrowserEnvironment {
  prefersDark: boolean;
  width: number;
  height: number;
  devicePixelRatio: number;
  locale: string;
}

class HostContext extends EventEmitter {
  identity: HostIdentity | null = null;
  paths: HostPaths | null = null;
  browser: BrowserEnvironment = { prefersDark: false, width: 1440, height: 900, devicePixelRatio: 1, locale: 'en-US' };
  lastActivity = Date.now();

  requirePaths(): HostPaths {
    if (!this.paths) throw new Error('Alran host paths are not configured');
    return this.paths;
  }
}

export const hostContext = new HostContext();

/** Thrown for Electron features the browser build does not have; the message names the feature. */
export class NotAvailableInBrowser extends Error {
  constructor(feature: string) {
    super(`${feature} is not available in the browser version of Alran`);
    this.name = 'NotAvailableInBrowser';
  }
}
