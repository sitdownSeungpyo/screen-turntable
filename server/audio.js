// Passive PipeWire capture of the default sink's monitor via pw-record (never changes audio settings).
//
// Without --target, `stream.capture.sink=true` makes WirePlumber link the stream to the monitor of the
// current default sink (verified on PipeWire 1.0.5 / WirePlumber 0.4.17). LPV_TARGET pins a node instead.
// node.passive=true: this stream alone never keeps the sink running.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

export const SAMPLE_RATE = 48000;
export const CHANNELS = 2;

const STREAM_PROPS =
  '{ stream.capture.sink=true node.name=lp-turntable-capture ' +
  'media.name="LP Turntable visualizer" node.passive=true }';

export function pwRecordArgs(target = process.env.LPV_TARGET) {
  const args = ['-P', STREAM_PROPS];
  if (target) args.push('--target', target);
  args.push('--format', 's16', '--rate', String(SAMPLE_RATE), '--channels', String(CHANNELS), '-');
  return args;
}

const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 10000;
const KILL_GRACE_MS = 2000;

/**
 * Events: 'data' (Buffer of s16le stereo), 'status' ({ capture: 'idle'|'running'|'error', message? }).
 */
export class Capture extends EventEmitter {
  constructor({ command = 'pw-record', args = pwRecordArgs() } = {}) {
    super();
    this.command = command;
    this.args = args;
    this.child = null;
    this.wanted = false;
    this.backoff = BACKOFF_MIN_MS;
    this.retryTimer = null;
    this.state = 'idle';
    this.message = undefined;
  }

  _setState(capture, message) {
    if (capture === this.state && message === this.message) return;
    this.state = capture;
    this.message = message;
    this.emit('status', this.status());
  }

  status() {
    return this.message ? { capture: this.state, message: this.message } : { capture: this.state };
  }

  start() {
    this.wanted = true;
    if (!this.child && !this.retryTimer) this._spawn();
  }

  _spawn() {
    this.retryTimer = null;
    if (!this.wanted) return;
    let child;
    try {
      child = spawn(this.command, this.args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      this._scheduleRetry(`spawn failed: ${err.message}`);
      return;
    }
    this.child = child;
    const startedAt = Date.now();
    let stderrTail = '';
    let finished = false;
    const finish = (why) => {
      if (finished || this.child !== child) return;
      finished = true;
      this.child = null;
      if (!this.wanted) {
        this._setState('idle');
        return;
      }
      if (child.lpStopRequested) {
        this._spawn(); // stop() then start() raced with the old process exiting
        return;
      }
      if (Date.now() - startedAt > 10000) this.backoff = BACKOFF_MIN_MS;
      this._scheduleRetry(why);
    };

    // No data flows while the (passive-captured) sink is suspended, so "running" means "process up".
    child.on('spawn', () => this._setState('running'));
    child.stdout.on('data', (buf) => {
      this.backoff = BACKOFF_MIN_MS;
      this.emit('data', buf);
    });
    child.stderr.on('data', (d) => {
      stderrTail = (stderrTail + d.toString()).slice(-300);
    });
    child.on('error', (err) => {
      // e.g. ENOENT: the process never started, so 'close' is not guaranteed.
      if (child.pid === undefined) finish(`${this.command}: ${err.message}`);
    });
    child.on('close', (code, signal) => {
      const last = stderrTail.trim().split('\n').pop();
      finish(`pw-record stopped (${last || `exit ${code ?? signal}`})`);
    });
  }

  _scheduleRetry(message) {
    if (!this.wanted) {
      this._setState('idle');
      return;
    }
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS);
    this._setState('error', `${message}; retry in ${Math.round(delay / 1000)} s`);
    this.retryTimer = setTimeout(() => this._spawn(), delay);
  }

  /** Stops capture; resolves once the child process has exited. */
  stop() {
    this.wanted = false;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const child = this.child;
    if (!child) {
      this._setState('idle');
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
      child.once('close', () => {
        clearTimeout(killTimer);
        resolve();
      });
      child.lpStopRequested = true;
      child.kill('SIGTERM');
    });
  }

  /** Last-resort synchronous kill (process 'exit' handler). */
  killNow() {
    this.wanted = false;
    if (this.child && this.child.exitCode === null) this.child.kill('SIGKILL');
  }
}
