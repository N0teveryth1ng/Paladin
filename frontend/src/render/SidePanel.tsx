'use client';

import { Trash2, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '../../components/ui/button';
import { Input, Textarea } from '../../components/ui/input';
import type { Component, ComponentType, Connection, ConnectionType, Group } from '../types/architecture.generated';
import type { Entry, ThemeName } from '../app/modes';
import type { Selection } from './selection';

const COMPONENT_TYPES: ComponentType[] = [
  'client', 'api_gateway', 'load_balancer', 'service', 'worker', 'database', 'cache',
  'message_queue', 'object_storage', 'cdn', 'auth_provider', 'search_index', 'scheduler',
  'external_service', 'dns', 'waf', 'nat_gateway', 'vpc_endpoint', 'serverless_function', 'container_platform', 'stream_platform', 'data_warehouse', 'notification_service', 'observability', 'secrets_manager', 'backup_service',
];

const fieldClass =
  'flex flex-col gap-1.5 text-[11px] font-medium text-fg-muted';
const controlClass =
  'h-9 w-full rounded-lg border border-line bg-panel px-3 text-xs text-fg outline-none transition-colors placeholder:text-fg-faint focus-visible:border-accent/50 focus-visible:ring-2 focus-visible:ring-accent/15';

export function SidePanel({
  entry,
  selection = null,
  onChangeComponent = () => {},
  onChangeConnection = () => {},
  onChangeGroup = () => {},
  onClearSelection = () => {},
  onDelete = () => {},
}: {
  entry: Entry;
  selection?: Selection;
  result?: unknown;
  theme?: ThemeName;
  onSelect?: (selection: Selection) => void;
  onChangeComponent?: (id: string, patch: Partial<Component>) => void;
  onChangeConnection?: (id: string, patch: Partial<Connection>) => void;
  onChangeGroup?: (id: string, patch: Partial<Group>) => void;
  onClearSelection?: () => void;
  onDelete?: () => void;
}) {
  if (selection === null) return null;

  const component = selection.kind === 'component'
    ? entry.draft.components.find((item) => item.id === selection.id)
    : undefined;
  const connection = selection.kind === 'edge'
    ? (entry.draft.connections ?? []).find((item) => item.id === selection.id)
    : undefined;
  const group = selection.kind === 'group'
    ? (entry.draft.groups ?? []).find((item) => item.id === selection.id)
    : undefined;

  return (
    <aside
      className="absolute right-4 top-16 z-30 w-[268px] overflow-hidden rounded-lg border border-line bg-panel"
      data-testid="side-panel"
      aria-label="Selection inspector"
    >
      <div className="inspector-heading flex items-center justify-between border-b border-line px-3.5 py-2.5 text-[11px] font-medium text-fg-muted">
        <span>{selection.kind === 'edge' ? 'Connection' : selection.kind === 'group' ? 'Group' : 'Box'}</span>
        <button type="button" className="icon-button grid h-6 w-6 place-items-center rounded-lg text-fg-muted transition-colors hover:bg-active hover:text-fg" onClick={onClearSelection} aria-label="Close inspector">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {component ? (
        <div className="inspector-fields flex flex-col gap-3 p-3.5">
          <label className={fieldClass}>Name<Input autoFocus value={component.name} className={controlClass} onChange={(event) => onChangeComponent(component.id, { name: event.target.value })} /></label>
          <label className={fieldClass}>Kind<select value={component.type} className={controlClass} onChange={(event) => onChangeComponent(component.id, { type: event.target.value as ComponentType })}>{COMPONENT_TYPES.map((type) => <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>)}</select></label>
          <label className={fieldClass}>Technology<Input value={component.technology ?? ''} placeholder="Optional" className={controlClass} onChange={(event) => onChangeComponent(component.id, { technology: event.target.value || null })} /></label>
          <label className={fieldClass}>Description<Textarea rows={3} className={`${controlClass} h-auto resize-y py-2`} value={component.description} onChange={(event) => onChangeComponent(component.id, { description: event.target.value })} /></label>
          <DeleteButton onClick={onDelete}>Delete box</DeleteButton>
        </div>
      ) : null}

      {connection ? (
        <div className="inspector-fields flex flex-col gap-3 p-3.5">
          <div className="connection-endpoints flex items-center gap-2 text-xs text-fg-2">
            {entry.draft.components.find((item) => item.id === connection.from)?.name ?? connection.from}
            <span aria-hidden="true" className="text-accent">→</span>
            {entry.draft.components.find((item) => item.id === connection.to)?.name ?? connection.to}
          </div>
          <label className={fieldClass}>Label<Input autoFocus value={connection.label} className={controlClass} onChange={(event) => onChangeConnection(connection.id, { label: event.target.value })} /></label>
          <label className={fieldClass}>Flow<select value={connection.type} className={controlClass} onChange={(event) => onChangeConnection(connection.id, { type: event.target.value as ConnectionType })}><option value="sync">Request / response</option><option value="async">Async</option></select></label>
          <DeleteButton onClick={onDelete}>Delete connection</DeleteButton>
        </div>
      ) : null}

      {group ? (
        <div className="inspector-fields flex flex-col gap-3 p-3.5">
          <label className={fieldClass}>Name<Input autoFocus value={group.name} className={controlClass} onChange={(event) => onChangeGroup(group.id, { name: event.target.value })} /></label>
          <label className={fieldClass}>Description<Textarea rows={3} className={`${controlClass} h-auto resize-y py-2`} value={group.description} onChange={(event) => onChangeGroup(group.id, { description: event.target.value })} /></label>
          <DeleteButton onClick={onDelete}>Delete group</DeleteButton>
        </div>
      ) : null}
    </aside>
  );
}

function DeleteButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button type="button" variant="destructive" size="xs" className="delete-button mt-1 self-start" onClick={onClick}>
      <Trash2 className="h-3 w-3" aria-hidden="true" />
      {children}
    </Button>
  );
}
