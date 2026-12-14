/** A user's latest request remains authoritative while WebKit is acknowledging it. */
export interface PlaybackRequest {
  paused: boolean;
  started: boolean;
  completed: boolean;
  observed: boolean;
}

export class PlaybackIntent {
  private latest: PlaybackRequest | null = null;

  paused(actual: boolean): boolean { return this.latest?.paused ?? actual; }
  request(paused: boolean): PlaybackRequest {
    const request = { paused, started: false, completed: false, observed: false };
    this.latest = request;
    return request;
  }
  start(request: PlaybackRequest | null): void {
    if (request === this.latest && request) request.started = true;
  }
  complete(request: PlaybackRequest | null, paused?: boolean): void {
    if (!request || request !== this.latest) return;
    request.completed = true;
    if (paused !== undefined && paused !== request.paused) {
      request.paused = paused; request.observed = false;
    }
    if (request.observed) this.latest = null;
  }
  observe(paused: boolean, stoppedAtBoundary = false): void {
    const request = this.latest;
    if (!request?.started) return;
    // A queued old poll cannot acknowledge a command that has not been sent.
    if (paused === request.paused) request.observed = true;
    if (request.completed && (request.observed || stoppedAtBoundary)) this.latest = null;
  }
  discard(request: PlaybackRequest | null): void {
    if (request === this.latest) this.latest = null;
  }
  reset(): void { this.latest = null; }
}
