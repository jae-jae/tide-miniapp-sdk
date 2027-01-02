/**
 * Pure episode queue, 5-second end-of-episode countdown, preload trigger, and state event builder.
 * Used by the simulator shell/host and covered directly by unit tests.
 */
export class PlayerQueueController {
  constructor({ list = 1, title = '', titles = [], index = 0, position = 0, audio = false, onState, onCountdown, onAdvance, onPreload, setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {}) {
    this.list = list;
    this.title = title;
    this.titles = titles;
    this.index = index;
    this.position = position;
    this.audio = Boolean(audio);
    this.duration = 0;
    this.state = 'loading';
    this.countdown = null;
    this.preloadedIndices = new Set();
    this._timer = null;

    this.onState = onState || (() => {});
    this.onCountdown = onCountdown || (() => {});
    this.onAdvance = onAdvance || (() => {});
    this.onPreload = onPreload || (() => {});
    this._setInterval = setIntervalFn;
    this._clearInterval = clearIntervalFn;
  }

  get hasNext() {
    return this.index + 1 < this.titles.length;
  }

  get currentTitle() {
    return this.titles[this.index] ?? '';
  }

  get nextTitle() {
    return this.titles[this.index + 1] ?? '';
  }

  emitState(state, extra = {}) {
    this.state = state;
    if (typeof extra.position === 'number' && Number.isFinite(extra.position)) {
      this.position = extra.position;
    }
    if (typeof extra.duration === 'number' && Number.isFinite(extra.duration)) {
      this.duration = extra.duration;
    }

    let payload;
    if (state === 'loading') {
      payload = { state: 'loading', index: this.index };
    } else if (state === 'failed') {
      payload = { state: 'failed', index: this.index, message: String(extra.message || 'Playback failed') };
    } else {
      payload = {
        state,
        index: this.index,
        position: this.position,
        duration: this.duration,
      };
    }

    this.onState(payload);
    return payload;
  }

  maybePreloadNext(position = this.position) {
    if (!this.hasNext) return false;
    const nextIdx = this.index + 1;
    if (position > 5 && !this.preloadedIndices.has(nextIdx)) {
      this.preloadedIndices.add(nextIdx);
      this.onPreload(nextIdx);
      return true;
    }
    return false;
  }

  handleEnded(position, duration) {
    this.emitState('ended', { position, duration });
    if (!this.hasNext) return;
    this.startCountdown(5);
  }

  startCountdown(seconds = 5) {
    this.cancelCountdown();
    this.countdown = seconds;
    this.onCountdown(this.countdown, this.nextTitle);
    this._timer = this._setInterval(() => {
      if (this.countdown === null) {
        this.cancelCountdown();
        return;
      }
      this.countdown -= 1;
      if (this.countdown <= 0) {
        const nextIdx = this.index + 1;
        this.cancelCountdown();
        if (nextIdx < this.titles.length) {
          this.go(nextIdx);
        }
      } else {
        this.onCountdown(this.countdown, this.nextTitle);
      }
    }, 1000);
  }

  cancelCountdown() {
    if (this._timer !== null) {
      this._clearInterval(this._timer);
      this._timer = null;
    }
    if (this.countdown !== null) {
      this.countdown = null;
      this.onCountdown(null, this.nextTitle);
    }
  }

  go(targetIndex) {
    if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= this.titles.length) {
      return false;
    }
    this.cancelCountdown();
    this.index = targetIndex;
    this.position = 0;
    this.duration = 0;
    this.emitState('loading');
    this.onAdvance(targetIndex);
    return true;
  }

  next() {
    if (!this.hasNext) return false;
    return this.go(this.index + 1);
  }

  seek(position) {
    if (typeof position !== 'number' || !Number.isFinite(position) || position < 0) {
      return false;
    }
    this.cancelCountdown();
    this.position = this.duration > 0 ? Math.min(this.duration, position) : position;
    if (this.state === 'ended') {
      this.state = 'paused';
    }
    this.emitState(this.state, { position: this.position, duration: this.duration });
    return true;
  }

  close() {
    this.cancelCountdown();
    return this.emitState('closed');
  }
}
