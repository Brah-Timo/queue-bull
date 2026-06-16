// ─────────────────────────────────────────────────────────────────────────────
// Minimal structured logger — zero dependencies, disable-able at runtime
// ─────────────────────────────────────────────────────────────────────────────

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  level: LogLevel;
  ns: string;       // namespace, e.g. 'Queue:emails'
  msg: string;
  data?: unknown;
  ts: string;       // ISO-8601
}

export type LogHandler = (entry: LogEntry) => void;

const DEFAULT_HANDLER: LogHandler = (entry) => {
  const prefix = `[queue-bull:${entry.ns}] [${entry.level.toUpperCase()}] ${entry.ts}`;
  const line = entry.data
    ? `${prefix} ${entry.msg} ${JSON.stringify(entry.data)}`
    : `${prefix} ${entry.msg}`;

  if (entry.level === 'error') {
    console.error(line);
  } else if (entry.level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
};

export class Logger {
  private ns: string;
  private enabled: boolean;
  private handler: LogHandler;

  constructor(namespace: string, enabled = false, handler: LogHandler = DEFAULT_HANDLER) {
    this.ns = namespace;
    this.enabled = enabled;
    this.handler = handler;
  }

  private emit(level: LogLevel, msg: string, data?: unknown): void {
    if (!this.enabled && level !== 'error' && level !== 'warn') return;
    this.handler({ level, ns: this.ns, msg, data, ts: new Date().toISOString() });
  }

  debug(msg: string, data?: unknown): void { this.emit('debug', msg, data); }
  info(msg:  string, data?: unknown): void { this.emit('info',  msg, data); }
  warn(msg:  string, data?: unknown): void { this.emit('warn',  msg, data); }
  error(msg: string, data?: unknown): void { this.emit('error', msg, data); }

  child(subNs: string): Logger {
    return new Logger(`${this.ns}:${subNs}`, this.enabled, this.handler);
  }
}

// Global custom handler override — set once, applies everywhere
let globalHandler: LogHandler = DEFAULT_HANDLER;

export function setLogHandler(handler: LogHandler): void {
  globalHandler = handler;
}

export function getLogHandler(): LogHandler {
  return globalHandler;
}

export function createLogger(namespace: string, verbose = false): Logger {
  return new Logger(namespace, verbose, globalHandler);
}
