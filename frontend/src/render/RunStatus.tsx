import {
  formatElapsed,
  formatRunMaximum,
  type PendingRun,
  type RunErrorView,
} from '../app/live';

/** Progress is indeterminate: elapsed time and the server maximum, never a fake percentage. */
export function RunStatus({
  run,
  error,
}: {
  run: PendingRun | null;
  error: RunErrorView | null;
}) {
  if (error !== null) {
    const heading =
      error.code === 'rate_limited'
        ? 'Daily limit reached'
        : error.code === 'run_timeout' || error.code === 'provider_timeout'
          ? 'Run timed out'
          : 'Run failed';
    const tone =
      error.code === 'rate_limited'
        ? 'rate-limited'
        : error.code === 'run_timeout' || error.code === 'provider_timeout'
          ? 'timeout'
          : 'other';
    return (
      <div
        className={`error-card run-error error-${tone} rounded-lg border border-danger/25 bg-danger/10 px-4 py-3 text-xs text-danger`}
        role="alert"
        data-testid="run-error"
        data-code={error.code}
      >
        <h2 className="m-0 text-[13px] font-medium">{heading}</h2>
        <p className="m-0 mt-1 text-danger/80">{error.message}</p>
      </div>
    );
  }

  if (run === null) {
    return (
      <div className="run-status run-idle hidden" data-testid="run-status" data-state="idle">
        <span className="run-state text-xs text-fg-muted">Ready</span>
      </div>
    );
  }

  return (
    <div
      className="run-status run-active flex items-center gap-2.5 rounded-lg border border-accent/20 bg-accent/10 px-3 py-2 text-[11px] text-accent"
      data-testid="run-status"
      data-state={run.state}
      data-elapsed={formatElapsed(run.elapsedMs)}
    >
      <span className="run-state font-medium text-accent">{run.state === 'queued' ? 'Queued' : 'Running'}</span>
      <span className="run-elapsed tabular-nums text-accent/80" data-testid="run-elapsed">
        {formatElapsed(run.elapsedMs)}
      </span>
      <span className="run-maximum tabular-nums text-accent/60" data-testid="run-max">
        {formatRunMaximum(run.maxRunSeconds)}
      </span>
      <div
        className="progress-track h-1 w-16 overflow-hidden rounded-full bg-accent/15"
        role="progressbar"
        aria-label="Run progress"
        data-testid="run-progress"
      >
        <div className="progress-indeterminate h-full w-2/5 animate-pulse rounded-full" />
      </div>
    </div>
  );
}
