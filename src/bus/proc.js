import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { spawnSync } from 'node:child_process';

// `comm` (field 2) is wrapped in parens and may itself contain spaces and
// parens, so split after the LAST ')'. Field order after comm:
// state(3) ppid(4) pgrp(5) session(6) tty_nr(7) ... starttime(22).
// `after` is zero-indexed from field 3, so field N is after[N - 3].
const FIELD = (n) => n - 3;

export function parseStat(text) {
  if (!text) return null;
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < 0 || close < open) return null;

  const pid = Number.parseInt(text.slice(0, open).trim(), 10);
  const comm = text.slice(open + 1, close);
  const after = text.slice(close + 1).trim().split(/\s+/);
  const ppid = Number.parseInt(after[FIELD(4)], 10);
  const ttyNr = Number.parseInt(after[FIELD(7)], 10);
  if (![pid, ppid, ttyNr].every(Number.isInteger)) return null;

  const raw = Number.parseInt(after[FIELD(22)], 10);
  const starttime = Number.isInteger(raw) ? raw : null;
  return { pid, ppid, comm, tty: ttyNr === 0 ? null : true, ttyNr: ttyNr === 0 ? null : ttyNr, starttime };
}

const DARWIN_ROW = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s+(.+)$/;
const DARWIN_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DARWIN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function normalizeDarwinTty(raw) {
  if (raw === '??') return null;
  const match = /^(?:tty)?s([0-9a-f]+)$/i.exec(raw);
  if (!match) throw new Error(`Darwin ps: unsafe Darwin tty ${JSON.stringify(raw)}`);
  return `ttys${match[1]}`;
}

export function parseDarwinRow(line) {
  const match = DARWIN_ROW.exec(line);
  if (!match) throw new Error(`Darwin ps: malformed row ${JSON.stringify(line)}`);
  const pid = Number(match[1]);
  const ppid = Number(match[2]);
  const day = Number(match[6]);
  const hour = Number(match[7]);
  const minute = Number(match[8]);
  const second = Number(match[9]);
  const year = Number(match[10]);
  const month = DARWIN_MONTHS.indexOf(match[5]);
  const started = new Date(0);
  started.setFullYear(year, month, day);
  started.setHours(hour, minute, second, 0);
  const starttime = started.getTime() / 1000;
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(ppid) || ppid < 0
      || started.getFullYear() !== year || started.getMonth() !== month
      || started.getDate() !== day || started.getHours() !== hour
      || started.getMinutes() !== minute || started.getSeconds() !== second
      || DARWIN_WEEKDAYS[started.getDay()] !== match[4]
      || !Number.isInteger(starttime) || match[11].trim() === '') {
    throw new Error(`Darwin ps: malformed row ${JSON.stringify(line)}`);
  }
  return {
    pid,
    ppid,
    comm: basename(match[11]),
    tty: normalizeDarwinTty(match[3]),
    starttime,
  };
}

const defaultReadStat = (pid) => {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return null;
  }
};

const defaultKill = (pid, signal) => process.kill(pid, signal);

/** @param {string[]} args @param {(file: string, args: string[], options: object) => {error?: Error, signal?: string | null, status?: number | null, stdout?: string}} [spawn] */
export const runDarwinPs = (args, spawn = spawnSync) => {
  const result = spawn('/bin/ps', args, {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (result.error) throw new Error(`Darwin ps: spawn failed: ${result.error.message}`);
  if (result.signal) throw new Error(`Darwin ps: terminated by signal ${result.signal}`);
  if (result.status !== 0) throw new Error(`Darwin ps: exited with status ${result.status}`);
  return result.stdout;
};

const exists = (pid, kill) => {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

const cachedLockHolderAlive = (freshRecordOf, pidExists) => {
  const cache = new Map();
  return (pid, options = {}) => {
    const { starttime = null } = options;
    const key = `${pid}:${starttime}`;
    if (cache.has(key)) return cache.get(key);

    let alive = false;
    if (pidExists(pid)) {
      try {
        const record = freshRecordOf(pid, options);
        alive = !Number.isInteger(record?.starttime) || record.starttime === starttime;
      } catch {
        alive = true;
      }
    }
    cache.set(key, alive);
    return alive;
  };
};

/**
 * What terminal ownership needs of the process table.
 *
 * @typedef {object} TerminalProcessOps
 * @property {(pid: number) => {pid?: number, tty?: string | boolean | null, ttyNr?: number | null, starttime?: number | null} | null} recordOf
 * @property {(pid: number) => number | null} startTimeOf
 * @property {(pid: number, identity: {starttime: number}) => boolean} ownerAlive
 */

/**
 * @param {object} [options]
 * @param {string} [options.platform]
 * @param {(pid: number) => string | null} [options.readStat]
 * @param {(args: string[]) => string | undefined} [options.runPs]
 * @param {(pid: number, signal: number) => unknown} [options.kill] throws as process.kill does
 */
export function createProcessOps({
  platform = process.platform,
  readStat = defaultReadStat,
  runPs = runDarwinPs,
  kill = defaultKill,
} = {}) {
  if (platform === 'linux') {
    const freshRecordOf = (pid, { readStat: read = readStat } = {}) => parseStat(read(pid));
    const recordOf = freshRecordOf;
    const freshStartTimeOf = (pid, options) => freshRecordOf(pid, options)?.starttime ?? null;
    const startTimeOf = freshStartTimeOf;
    const pidExists = (pid) => exists(pid, kill);
    const lockHolderAlive = cachedLockHolderAlive(freshRecordOf, pidExists);
    return {
      recordOf,
      startTimeOf,
      freshRecordOf,
      freshStartTimeOf,
      pidExists,
      lockHolderAlive,
      /** @param {number} pid @param {{starttime?: number | null, readStat?: typeof readStat}} [identity] */
      isAlive(pid, { starttime = null, readStat: read = readStat } = {}) {
        return pidExists(pid)
          && Number.isInteger(starttime)
          && startTimeOf(pid, { readStat: read }) === starttime;
      },
      /** @param {number} pid @param {{starttime?: number | null}} [identity] */
      ownerAlive(pid, { starttime = null } = {}) {
        return pidExists(pid)
          && Number.isInteger(starttime)
          && freshStartTimeOf(pid) === starttime;
      },
    };
  }

  if (platform === 'darwin') {
    const freshRecordOf = (pid) => {
      const output = runPs(['-p', String(pid), '-o', 'pid=,ppid=,tty=,lstart=,comm=']);
      if (typeof output !== 'string' || output.trim() === '') return null;
      const lines = output.trimEnd().split('\n');
      if (lines.length !== 1) throw new Error('Darwin ps: malformed output');
      const record = parseDarwinRow(lines[0]);
      return record.pid === pid ? record : null;
    };
    const recordOf = freshRecordOf;
    const startTimeOf = (pid) => recordOf(pid)?.starttime ?? null;
    const freshStartTimeOf = (pid) => freshRecordOf(pid)?.starttime ?? null;
    const pidExists = (pid) => exists(pid, kill);
    const lockHolderAlive = cachedLockHolderAlive(freshRecordOf, pidExists);
    return {
      recordOf,
      startTimeOf,
      freshRecordOf,
      freshStartTimeOf,
      pidExists,
      lockHolderAlive,
      /** @param {number} pid @param {{starttime?: number | null}} [identity] */
      isAlive(pid, { starttime = null } = {}) {
        return pidExists(pid)
          && Number.isInteger(starttime)
          && startTimeOf(pid) === starttime;
      },
      /** @param {number} pid @param {{starttime?: number | null}} [identity] */
      ownerAlive(pid, { starttime = null } = {}) {
        return pidExists(pid)
          && Number.isInteger(starttime)
          && freshStartTimeOf(pid) === starttime;
      },
    };
  }

  throw new Error(`unsupported process platform: ${platform}`);
}

export const defaultProcessOps = createProcessOps();
export const recordOf = (...args) => defaultProcessOps.recordOf(...args);
export const startTimeOf = (...args) => defaultProcessOps.startTimeOf(...args);
export const freshRecordOf = (...args) => defaultProcessOps.freshRecordOf(...args);
export const freshStartTimeOf = (...args) => defaultProcessOps.freshStartTimeOf(...args);
/** @param {number} pid @param {{starttime?: number | null, readStat?: (pid: number) => string | null}} [options] */
export const isAlive = (pid, options) => defaultProcessOps.isAlive(pid, options);
/** @type {typeof defaultProcessOps.ownerAlive} */
export const ownerAlive = (...args) => defaultProcessOps.ownerAlive(...args);
export const lockHolderAlive = (...args) => defaultProcessOps.lockHolderAlive(...args);
export const pidExists = (...args) => defaultProcessOps.pidExists(...args);
