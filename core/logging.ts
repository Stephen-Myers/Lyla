import fs from 'node:fs';
import path from 'node:path';
import type { LoggingConfig } from '../shared/types';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface LogEntry {
  ts: string;
  level: LogLevel;
  category: string;
  message: string;
  data?: unknown;
}

/** A log file past this size continues in a new numbered file for the same day. */
export const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024;

export class Logger {
  private level: LogLevel = 'info';
  private conversationLogging = false;
  private stream: fs.WriteStream | null = null;
  private logPath: string | null = null;
  private root: string | null = null;
  private dir: string | null = null;
  private day = '';
  private part = 1;
  private bytesWritten = 0;

  configure(config: LoggingConfig): void {
    this.level = config.level;
    this.conversationLogging = config.conversationLogging;
  }

  initFileSink(userDataPath?: string): void {
    try {
      // The app passes its user-data folder. Tests and scripts log under the working folder.
      const root = userDataPath ?? this.root ?? path.join(process.cwd(), 'data');
      this.root = root;
      this.dir = path.join(root, 'logs');
      fs.mkdirSync(this.dir, { recursive: true });
      this.day = '';
      this.openFile();
    } catch {
      // File logging is best-effort.
    }
  }

  /** The file being written now, so cleanup can leave it alone. */
  currentLogPath(): string | null {
    return this.logPath;
  }

  /**
   * Open today's file. A new day starts a new file, and a file over
   * MAX_LOG_FILE_BYTES continues in lyla-<day>-2.log, -3.log, and so on.
   */
  private openFile(): void {
    if (!this.dir) return;
    this.stream?.end();
    this.stream = null;
    const day = new Date().toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.part = 1;
    }
    for (;;) {
      const name = this.part === 1 ? `lyla-${day}.log` : `lyla-${day}-${this.part}.log`;
      this.logPath = path.join(this.dir, name);
      this.bytesWritten = fs.existsSync(this.logPath) ? fs.statSync(this.logPath).size : 0;
      if (this.bytesWritten < MAX_LOG_FILE_BYTES) break;
      this.part += 1;
    }
    this.stream = fs.createWriteStream(this.logPath, { flags: 'a' });
  }

  private shouldLog(level: LogLevel): boolean {
    return LEVEL_ORDER[level] >= LEVEL_ORDER[this.level];
  }

  private write(level: LogLevel, category: string, message: string, data?: unknown): void {
    if (!this.shouldLog(level)) return;
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level,
      category,
      message,
      data,
    };
    const line = JSON.stringify(entry);
    const consoleFn =
      level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
    consoleFn(`[${entry.ts}] [${level}] [${category}] ${message}`, data ?? '');
    if (!this.stream) return;
    try {
      if (new Date().toISOString().slice(0, 10) !== this.day) {
        this.openFile();
      } else if (this.bytesWritten >= MAX_LOG_FILE_BYTES) {
        this.part += 1;
        this.openFile();
      }
    } catch {
      // Keep writing to the current file if a new one cannot be opened.
    }
    this.stream?.write(`${line}\n`);
    this.bytesWritten += Buffer.byteLength(line) + 1;
  }

  debug(category: string, message: string, data?: unknown): void {
    this.write('debug', category, message, data);
  }

  info(category: string, message: string, data?: unknown): void {
    this.write('info', category, message, data);
  }

  warn(category: string, message: string, data?: unknown): void {
    this.write('warn', category, message, data);
  }

  error(category: string, message: string, data?: unknown): void {
    this.write('error', category, message, data);
  }

  conversation(role: string, content: string): void {
    if (!this.conversationLogging) return;
    this.info('conversation', role, { content });
  }

  async clearLogs(): Promise<void> {
    if (!this.logPath) return;
    this.stream?.end();
    this.stream = null;
    const dir = path.dirname(this.logPath);
    for (const file of fs.readdirSync(dir)) {
      if (file.startsWith('lyla-') && file.endsWith('.log')) {
        fs.unlinkSync(path.join(dir, file));
      }
    }
    this.initFileSink();
  }
}

export const logger = new Logger();
