'use client';

import {
  BookmarkPlus,
  Clipboard,
  Download,
  FileCode2,
  FolderOpen,
  History,
  Image as ImageIcon,
  LayoutTemplate,
  Maximize2,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Redo2,
  RotateCcw,
  Save,
  ScanSearch,
  SquarePlus,
  Sun,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import type { ThemeName } from '../app/modes';
import type { Entry, FixtureName } from '../app/modes';

type ToolIconName =
  | 'new' | 'open' | 'save' | 'undo' | 'redo' | 'fit' | 'export' | 'copy'
  | 'check' | 'theme' | 'moon' | 'image' | 'history' | 'template' | 'import' | 'review' | 'reset';

const ICONS: Record<ToolIconName, LucideIcon> = {
  new: SquarePlus,
  open: FolderOpen,
  save: Save,
  undo: Undo2,
  redo: Redo2,
  fit: Maximize2,
  export: Download,
  copy: Clipboard,
  check: BookmarkPlus,
  theme: Sun,
  moon: Moon,
  image: ImageIcon,
  history: History,
  template: LayoutTemplate,
  import: FileCode2,
  review: ScanSearch,
  reset: RotateCcw,
};

function ToolIcon({ name }: { name: ToolIconName }) {
  const Icon = ICONS[name];
  return <Icon className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />;
}

export function Toolbar({
  theme,
  locked,
  onNew,
  onOpen,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  onTheme,
  onFit,
  onDownload,
  onDownloadPng,
  onDownloadBundle,
  onSave,
  onCopy,
  onCopyImage,
  onCheckpoint,
  onHistory,
  onReset,
  onTemplates,
  onImportSource,
  onReview,
  collapsed = false,
  onToggleSidebar = () => {},
  variant = 'bar',
}: {
  title?: string;
  entry?: Entry;
  theme: ThemeName;
  locked: boolean;
  onNew?: () => void;
  onOpen?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onFixture?: (name: FixtureName) => void;
  onTheme: () => void;
  onFit: () => void;
  onDownload?: () => void;
  onDownloadPng?: () => void;
  onDownloadBundle?: () => void;
  onSave?: () => void;
  onCopy?: () => void;
  onCopyImage?: () => void;
  onCheckpoint?: () => void;
  onHistory?: () => void;
  onReset?: () => void;
  onTemplates?: () => void;
  onImportSource?: () => void;
  onReview?: () => void;
  collapsed?: boolean;
  onToggleSidebar?: () => void;
  variant?: 'bar' | 'palette';
}) {
  const [copied, setCopied] = useState(false);
  const [copiedImage, setCopiedImage] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const exportButton = useRef<HTMLButtonElement>(null);
  const exportMenu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!exportOpen) return;
    // Capture phase: the canvas stops mousedown propagation, so a bubble
    // listener would never see clicks outside the sidebar.
    const onOutsidePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (exportButton.current?.contains(target) || exportMenu.current?.contains(target)) return;
      setExportOpen(false);
    };
    const onLayoutChange = () => setExportOpen(false);
    document.addEventListener('mousedown', onOutsidePointerDown, true);
    window.addEventListener('resize', onLayoutChange);
    window.addEventListener('scroll', onLayoutChange, true);
    return () => {
      document.removeEventListener('mousedown', onOutsidePointerDown, true);
      window.removeEventListener('resize', onLayoutChange);
      window.removeEventListener('scroll', onLayoutChange, true);
    };
  }, [exportOpen]);

  const copyDiagram = async (): Promise<void> => {
    await onCopy?.();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  const copyImage = async (): Promise<void> => {
    await onCopyImage?.();
    setCopiedImage(true);
    window.setTimeout(() => setCopiedImage(false), 1600);
  };

  const exportMenuStyle = (() => {
    const rect = exportButton.current?.getBoundingClientRect();
    if (!rect) return undefined;
    return {
      top: Math.max(8, Math.min(rect.top, window.innerHeight - 280)),
      left: rect.right + 8,
    };
  })();

  const isPalette = variant === 'palette';
  const paletteCols = collapsed ? 'grid-cols-1' : 'grid-cols-2';
  const paletteSquareClass = 'h-8 w-8 rounded-md border border-transparent p-0 text-gray-600 transition-colors hover:border-gray-200 hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400/50 focus-visible:ring-offset-0 dark:text-zinc-300 dark:hover:border-white/10 dark:hover:bg-[#2A2A2A] dark:hover:text-white';
  const microButtonClass = 'h-6 w-6 rounded-md p-0 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400/50 focus-visible:ring-offset-0 dark:text-zinc-400 dark:hover:bg-[#2A2A2A] dark:hover:text-white';

  const toolButton = (name: ToolIconName, testId: string, label: string, onClick?: () => void, disabled = false) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onClick={onClick}
      disabled={locked || disabled}
      data-testid={testId}
      title={label}
      aria-label={label}
      className={cn(isPalette && paletteSquareClass)}
    >
      <ToolIcon name={name} />
    </Button>
  );

  const exportMenuDropdown = exportOpen ? (
    <div
      ref={exportMenu}
      className="fixed z-[120] flex w-56 flex-col gap-0.5 rounded-lg border border-gray-200 bg-white p-1.5 shadow-md dark:border-white/10 dark:bg-[#1E1E1E]"
      role="group"
      aria-label="Export or save"
      style={exportMenuStyle}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setExportOpen(false);
          exportButton.current?.focus();
        }
      }}
    >
      {onDownload ? <ExportItem testId="download-diagram" label="SVG" hint="Scalable vector" onClick={onDownload} onSelect={() => setExportOpen(false)} /> : null}
      {onDownloadPng ? <ExportItem testId="download-png" label="PNG" hint="High resolution" onClick={onDownloadPng} onSelect={() => setExportOpen(false)} /> : null}
      {onDownloadBundle ? <ExportItem testId="download-bundle" label="JSON+PNG" hint="Design + image" onClick={onDownloadBundle} onSelect={() => setExportOpen(false)} /> : null}
      {onSave ? <ExportItem testId="save-file" label="Save" hint="Local .paladin.json" onClick={onSave} onSelect={() => setExportOpen(false)} /> : null}
      <div className="mt-1 border-t border-gray-200 px-2 py-2 text-[11px] leading-snug text-gray-500 dark:border-white/10 dark:text-zinc-400">
        Shareable read-only link: coming when hosted sharing is available.
      </div>
    </div>
  ) : null;

  const exportButtonEl = onDownload || onSave || onDownloadBundle || onCopyImage ? (
    <>
      <Button
        ref={exportButton}
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={() => setExportOpen((open) => !open)}
        disabled={locked}
        data-testid="export-menu-button"
        aria-expanded={exportOpen}
        title="Export / Save"
        aria-label="Export or save"
        className={cn(isPalette && paletteSquareClass, exportOpen && 'bg-active text-fg')}
      >
        <ToolIcon name="export" />
      </Button>
      {exportMenuDropdown}
    </>
  ) : null;

  const sidebarToggle = (
    <Button
      type="button"
      variant="secondary"
      size="icon-sm"
      onClick={onToggleSidebar}
      aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      aria-expanded={!collapsed}
      aria-controls="architecture-chat"
      data-testid="sidebar-toggle"
      className="fixed bottom-4 left-4 z-40 rounded-lg border border-gray-200 bg-white shadow-sm dark:border-white/10 dark:bg-[#1E1E1E]"
    >
      {collapsed ? <PanelLeftOpen className="h-3.5 w-3.5" /> : <PanelLeftClose className="h-3.5 w-3.5" />}
    </Button>
  );

  if (isPalette) {
    return (
      <>
        <div
          className="flex w-full flex-col gap-2 px-2 py-2"
          data-testid="toolbar"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="grid h-6 w-6 place-items-center rounded-md border border-gray-200 bg-gray-50 text-[11px] font-semibold text-gray-900 dark:border-white/10 dark:bg-[#2A2A2A] dark:text-white">
              P
            </span>
            <div className="flex items-center gap-1">
              <div role="group" aria-label="History" className="flex items-center">
                {onHistory ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={onHistory}
                    data-testid="history-button"
                    title="Version history"
                    aria-label="Version history"
                    className={cn(microButtonClass, collapsed && 'hidden')}
                  >
                    <History className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
              <div role="group" aria-label="Settings" className="flex items-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={onTheme}
                  data-testid="theme-button"
                  aria-label="Toggle theme"
                  title="Toggle theme"
                  className={cn(microButtonClass, collapsed && 'hidden')}
                >
                  {theme === 'light'
                    ? <Moon className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                    : <Sun className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />}
                </Button>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => setMoreOpen((open) => !open)}
                aria-expanded={moreOpen}
                data-testid="more-tools-button"
                aria-label="More tools"
                title="More tools"
                className={cn(microButtonClass, collapsed && 'hidden')}
              >
                <MoreHorizontal className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              </Button>
            </div>
          </div>

          <nav className="flex flex-col gap-2" aria-label="Canvas tools">
            <div className={cn('grid gap-1', collapsed ? 'grid-cols-1' : 'grid-cols-4')} data-testid="palette-primary-grid">
              <div className={cn('contents', paletteCols)} role="group" aria-label="File">
                {onNew ? toolButton('new', 'new-design', 'New design', onNew) : null}
                {onOpen ? toolButton('open', 'open-design', 'Open saved design', onOpen) : null}
                {onSave ? toolButton('save', 'quick-save', 'Save', onSave) : null}
              </div>
              <div className={cn('contents', paletteCols)} role="group" aria-label="Edit">
                {onUndo ? toolButton('undo', 'undo-button', 'Undo', onUndo, !canUndo) : null}
                {onRedo ? toolButton('redo', 'redo-button', 'Redo', onRedo, !canRedo) : null}
              </div>
              <div className={cn('contents', paletteCols)} role="group" aria-label="Design">
                {onTemplates ? toolButton('template', 'templates-button', 'Templates', onTemplates) : null}
                {onImportSource ? toolButton('import', 'import-source-button', 'Import source', onImportSource) : null}
              </div>
              <div className={cn('contents', paletteCols)} role="group" aria-label="View and export">
                {exportButtonEl}
                <div
                  hidden={!moreOpen}
                  className={cn('col-span-4 grid grid-cols-4 gap-1', !moreOpen && 'hidden')}
                  data-testid="more-tools-panel"
                >
                  {toolButton('fit', 'fit-button', 'Fit canvas', onFit)}
                  {onReview ? toolButton('review', 'review-button', 'Review architecture', onReview) : null}
                  {onCheckpoint ? toolButton('check', 'checkpoint-button', 'Save checkpoint', onCheckpoint) : null}
                  {onReset ? toolButton('reset', 'reset-canvas-button', 'Reload last valid state', onReset) : null}
                  {onCopy ? toolButton(copied ? 'check' : 'copy', 'copy-diagram', copied ? 'Copied' : 'Copy as Mermaid', () => void copyDiagram()) : null}
                  {onCopyImage ? toolButton(copiedImage ? 'check' : 'image', 'copy-image', copiedImage ? 'Copied' : 'Copy as image', () => void copyImage()) : null}
                </div>
              </div>
            </div>
          </nav>

          {locked ? (
            <span className="flex items-center justify-center gap-1.5 rounded-full border border-accent/20 bg-accent/10 px-2 py-1 text-[11px] font-medium text-accent" data-testid="lock-indicator" title="Drawing…">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
              {collapsed ? null : 'Drawing'}
            </span>
          ) : null}
        </div>

        {sidebarToggle}
      </>
    );
  }

  return (
    <>
      <header
        className="fixed left-[calc(var(--paladin-sidebar-width)+2rem)] right-4 top-4 z-30 flex h-11 items-center gap-1.5 rounded-lg border border-line bg-[var(--paladin-frost)] px-2"
        data-testid="toolbar"
      >
        <div className="flex shrink-0 items-center gap-2 border-r border-line px-1.5 pr-3">
          <span className="grid h-7 w-7 place-items-center rounded-lg border border-accent/25 text-[11px] font-medium text-accent">
            P
          </span>
        </div>

        <nav className="flex min-w-0 items-center gap-1 overflow-x-auto" aria-label="Canvas tools">
          <div className="flex shrink-0 items-center gap-0.5 first:border-l-0" role="group" aria-label="File">
            {onNew ? toolButton('new', 'new-design', 'New design', onNew) : null}
            {onOpen ? toolButton('open', 'open-design', 'Open saved design', onOpen) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5 border-l border-line pl-1.5" role="group" aria-label="Edit">
            {onUndo ? toolButton('undo', 'undo-button', 'Undo', onUndo, !canUndo) : null}
            {onRedo ? toolButton('redo', 'redo-button', 'Redo', onRedo, !canRedo) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5 border-l border-line pl-1.5" role="group" aria-label="Design">
            {onTemplates ? toolButton('template', 'templates-button', 'Templates', onTemplates) : null}
            {onImportSource ? toolButton('import', 'import-source-button', 'Import source', onImportSource) : null}
            {onReview ? toolButton('review', 'review-button', 'Review architecture', onReview) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5 border-l border-line pl-1.5" role="group" aria-label="History">
            {onCheckpoint ? toolButton('check', 'checkpoint-button', 'Save checkpoint', onCheckpoint) : null}
            {onReset ? toolButton('reset', 'reset-canvas-button', 'Reload last valid state', onReset) : null}
            {onHistory ? toolButton('history', 'history-button', 'Version history', onHistory) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5 border-l border-line pl-1.5" role="group" aria-label="View and export">
            {toolButton('fit', 'fit-button', 'Fit canvas', onFit)}
            {exportButtonEl}
            {onCopy ? toolButton(copied ? 'check' : 'copy', 'copy-diagram', copied ? 'Copied' : 'Copy as Mermaid', () => void copyDiagram()) : null}
            {onCopyImage ? toolButton(copiedImage ? 'check' : 'image', 'copy-image', copiedImage ? 'Copied' : 'Copy as image', () => void copyImage()) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5 border-l border-line pl-1.5" role="group" aria-label="Settings">
            <Button type="button" variant="ghost" size="icon-sm" onClick={onTheme} data-testid="theme-button" aria-label="Toggle theme" title="Toggle theme">
              <ToolIcon name={theme === 'light' ? 'moon' : 'theme'} />
            </Button>
          </div>
        </nav>

        {locked ? (
          <span className="ml-1 flex items-center gap-1.5 rounded-full border border-accent/20 bg-accent/10 px-2 py-1 text-[11px] font-medium text-accent" data-testid="lock-indicator" title="Drawing…">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
            Drawing
          </span>
        ) : null}
      </header>

      {sidebarToggle}
    </>
  );
}

function ExportItem({ testId, label, hint, onClick, onSelect }: { testId: string; label: string; hint: string; onClick: () => void; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={() => {
        onSelect();
        onClick();
      }}
      data-testid={testId}
      className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs text-gray-900 transition-colors hover:bg-gray-100 dark:text-zinc-100 dark:hover:bg-[#2A2A2A]"
    >
      <span className="font-medium">{label}</span>
      <small className="text-[11px] text-gray-500 dark:text-zinc-400">{hint}</small>
    </button>
  );
}
