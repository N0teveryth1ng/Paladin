import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Toolbar } from '../render/Toolbar';

afterEach(cleanup);

function renderToolbar(): void {
  render(
    <Toolbar
      theme="dark"
      locked={false}
      onTheme={() => {}}
      onFit={() => {}}
      onDownload={() => {}}
      onSave={() => {}}
    />,
  );
}

describe('compact toolbar', () => {
  it('groups tools and keeps the action test ids', () => {
    renderToolbar();

    expect(screen.getByRole('group', { name: 'File' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Edit' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Design' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'History' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'View and export' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByTestId('theme-button')).toHaveAttribute('aria-label', 'Toggle theme');
  });

  it('closes the export menu on outside mousedown, even when the canvas stops propagation', () => {
    renderToolbar();
    const button = screen.getByTestId('export-menu-button');

    fireEvent.click(button);
    expect(screen.getByTestId('download-diagram')).toBeTruthy();

    // React Flow stops mousedown propagation on its pane; the handler must
    // listen in the capture phase to see clicks outside the sidebar.
    const pane = document.createElement('div');
    pane.className = 'react-flow__pane';
    document.body.append(pane);
    pane.addEventListener('mousedown', (event) => event.stopPropagation());
    fireEvent.mouseDown(pane);

    expect(screen.queryByTestId('download-diagram')).toBeNull();
    pane.remove();
  });

  it('keeps the export menu open for clicks inside it and closes it on Escape', () => {
    const onSave = vi.fn();
    render(
      <Toolbar
        theme="light"
        locked={false}
        onTheme={() => {}}
        onFit={() => {}}
        onDownload={() => {}}
        onSave={onSave}
      />,
    );
    const button = screen.getByTestId('export-menu-button');

    fireEvent.click(button);
    const menu = screen.getByRole('group', { name: 'Export or save' });
    fireEvent.mouseDown(menu);
    expect(screen.getByTestId('save-file')).toBeTruthy();

    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByTestId('save-file')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('renders palette variant with role groups, testids, and a 2-column grid', () => {
    render(
      <Toolbar
        variant="palette"
        collapsed={false}
        theme="dark"
        locked={false}
        onNew={() => {}}
        onOpen={() => {}}
        onUndo={() => {}}
        onRedo={() => {}}
        canUndo
        canRedo
        onTemplates={() => {}}
        onImportSource={() => {}}
        onReview={() => {}}
        onCheckpoint={() => {}}
        onHistory={() => {}}
        onTheme={() => {}}
        onFit={() => {}}
        onDownload={() => {}}
        onSave={() => {}}
        onCopy={() => {}}
        onCopyImage={() => {}}
      />,
    );

    expect(screen.getByRole('group', { name: 'File' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Edit' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Design' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'History' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'View and export' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByTestId('toolbar')).toBeTruthy();
    expect(screen.getByTestId('new-design')).toBeTruthy();
    expect(screen.getByTestId('open-design')).toBeTruthy();
    expect(screen.getByTestId('undo-button')).toBeTruthy();
    expect(screen.getByTestId('redo-button')).toBeTruthy();
    expect(screen.getByTestId('templates-button')).toBeTruthy();
    expect(screen.getByTestId('import-source-button')).toBeTruthy();
    expect(screen.getByTestId('review-button')).toBeTruthy();
    expect(screen.getByTestId('checkpoint-button')).toBeTruthy();
    expect(screen.getByTestId('history-button')).toBeTruthy();
    expect(screen.getByTestId('fit-button')).toBeTruthy();
    expect(screen.getByTestId('export-menu-button')).toBeTruthy();
    expect(screen.getByTestId('copy-diagram')).toBeTruthy();
    expect(screen.getByTestId('copy-image')).toBeTruthy();
    expect(screen.getByTestId('theme-button')).toBeTruthy();
    expect(screen.getByTestId('sidebar-toggle')).toBeTruthy();

    const fileGroup = screen.getByRole('group', { name: 'File' });
    expect(fileGroup.className).toContain('grid-cols-2');
  });

  it('renders collapsed palette variant with a 1-column grid', () => {
    render(
      <Toolbar
        variant="palette"
        collapsed
        theme="dark"
        locked={false}
        onNew={() => {}}
        onOpen={() => {}}
        onTheme={() => {}}
        onFit={() => {}}
      />,
    );

    const fileGroup = screen.getByRole('group', { name: 'File' });
    expect(fileGroup.className).toContain('grid-cols-1');
    expect(screen.getByTestId('toolbar')).toBeTruthy();
  });

  it('renders a compact 2-row palette grid with eight square icon buttons', () => {
    render(
      <Toolbar
        variant="palette"
        theme="dark"
        locked={false}
        onNew={() => {}}
        onOpen={() => {}}
        onSave={() => {}}
        onUndo={() => {}}
        onRedo={() => {}}
        canUndo
        canRedo
        onTemplates={() => {}}
        onImportSource={() => {}}
        onTheme={() => {}}
        onFit={() => {}}
        onDownload={() => {}}
      />,
    );

    const grid = screen.getByTestId('palette-primary-grid');
    expect(grid.className).toContain('grid-cols-4');
    const primaryButtons = Array.from(grid.querySelectorAll('button')).filter(
      (button) => button.closest('[data-testid="more-tools-panel"]') === null,
    );
    expect(primaryButtons).toHaveLength(8);
    expect(primaryButtons.map((button) => button.getAttribute('data-testid'))).toEqual([
      'new-design',
      'open-design',
      'quick-save',
      'undo-button',
      'redo-button',
      'templates-button',
      'import-source-button',
      'export-menu-button',
    ]);
    for (const button of primaryButtons) {
      expect(button.className).toContain('h-8');
      expect(button.className).toContain('w-8');
      expect(button.querySelector('svg')?.getAttribute('class')).toContain('h-4 w-4');
    }

    expect(screen.getByTestId('more-tools-panel').hasAttribute('hidden')).toBe(true);
    fireEvent.click(screen.getByTestId('more-tools-button'));
    expect(screen.getByTestId('more-tools-panel').hasAttribute('hidden')).toBe(false);
  });
});
