import type { DisplayIssue, IssuesArtifact } from '../types/issues';

export function IssuesPanel({ artifact }: { artifact: IssuesArtifact }) {
  const invalid = artifact.issues.filter((issue) => issue.severity === 'invalid').length;
  const judgment = artifact.issues.filter((issue) => issue.severity === 'judgment').length;

  return (
    <section className="panel-section rounded-lg border border-line bg-hover p-4" data-testid="issues-panel">
      <h3 className="m-0 flex items-center gap-2 text-[12px] font-medium text-fg">
        Validator issues <span className="count rounded-full bg-active px-1.5 py-0.5 text-[11px] text-fg-muted">{artifact.issues.length}</span>
      </h3>
      <p className="panel-note mt-2 text-[11px] leading-relaxed text-fg-muted">
        {artifact.fixture} · rules {artifact.rules_version} · {invalid} invalid · {judgment} judgment
      </p>
      <p className="panel-note mt-1 text-[11px] leading-relaxed text-fg-muted">
        Read-only output of the committed validator artifact. It is never fed back into generation.
      </p>

      {artifact.issues.length === 0 ? (
        <p className="empty mt-3 text-[11px] text-fg-muted" data-testid="issues-empty">
          No issues
        </p>
      ) : (
        <ul className="issue-list mt-3 space-y-2">
          {artifact.issues.map((issue: DisplayIssue, index: number) => (
            <li
              key={`${issue.kind}-${issue.element_id ?? 'none'}-${index}`}
              className="issue-row rounded-lg border border-line bg-[var(--paladin-frost-strong)] p-2.5"
              data-testid="issue-row"
              data-severity={issue.severity}
              data-kind={issue.kind}
            >
              <div className="issue-head flex flex-wrap items-center gap-2 text-[11px]">
                <span className={`severity-badge severity-${issue.severity} rounded px-1.5 py-0.5 font-medium ${issue.severity === 'invalid' ? 'bg-danger/15 text-danger' : 'bg-warn/15 text-warn'}`}>
                  {issue.severity}
                </span>
                <span className="issue-kind text-fg-muted">{issue.kind}</span>
                <span className="issue-element font-mono text-fg-faint">{issue.element_id ?? '—'}</span>
              </div>
              <p className="issue-message mt-1.5 m-0 text-[11px] leading-relaxed text-fg-2">{issue.message}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
