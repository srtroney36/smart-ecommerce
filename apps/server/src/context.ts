// What every module is handed: the database, configuration, settings, the event bus and a logger. Created once
// at start-up (src/app.ts); tests build their own with createContext() over PGlite.
import type { Config } from './config.ts';
import type { Db } from './db/pool.ts';
import { EventBus } from './lib/events.ts';
import { settingsService, type SettingsService } from './modules/settings/service.ts';

export type Logger = {
  info: (obj: object | string, msg?: string) => void;
  warn: (obj: object | string, msg?: string) => void;
  error: (obj: object | string, msg?: string) => void;
};

export type Ctx = {
  db: Db;
  config: Config;
  settings: SettingsService;
  events: EventBus;
  log: Logger;
  // Outgoing HTTP (couriers, payment gateways, Meta, the AI provider). Tests replace it with a fake.
  fetch: typeof fetch;
};

export const consoleLogger: Logger = {
  info: (o, m) => console.log(m ?? '', typeof o === 'string' ? o : JSON.stringify(o)),
  warn: (o, m) => console.warn(m ?? '', typeof o === 'string' ? o : JSON.stringify(o)),
  error: (o, m) => console.error(m ?? '', typeof o === 'string' ? o : JSON.stringify(o)),
};

export function createContext(db: Db, config: Config, opts: { log?: Logger; fetch?: typeof fetch } = {}): Ctx {
  const log = opts.log ?? consoleLogger;
  return {
    db,
    config,
    settings: settingsService(db),
    events: new EventBus((name, err) => log.error({ event: name, error: String((err as Error)?.stack ?? err) }, 'event handler failed')),
    log,
    fetch: opts.fetch ?? fetch,
  };
}
