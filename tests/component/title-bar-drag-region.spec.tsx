import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '../helpers/render';
import { TitleBar } from '../../src/pages/Workspace/TitleBar';

const baseProps = {
  sidebarCollapsed: false,
  onToggleSidebar: () => {},
  onOpenSettings: () => {},
  onOpenPalette: () => {},
  shellOpen: false,
  shellAvailable: true,
  onToggleShell: () => {},
  builderOpen: false,
  builderAvailable: true,
  onToggleBuilder: () => {},
};

const region = (el: HTMLElement) => (el.style as unknown as Record<string, string>).WebkitAppRegion;

describe('TitleBar', () => {
  it('the bar is the window drag area; its controls opt out', () => {
    render(<TitleBar {...baseProps} />);
    const field = screen.getByRole('button', { name: 'Search collections and actions' });
    expect(region(field)).toBe('no-drag');
    expect(region(field.parentElement as HTMLElement)).toBe('drag');
  });

  it('carries no location breadcrumb', () => {
    render(<TitleBar {...baseProps} />);
    expect(screen.queryByRole('navigation', { name: 'Location' })).toBeNull();
  });

  it('has no theme toggle', () => {
    render(<TitleBar {...baseProps} />);
    expect(screen.queryByRole('button', { name: /Switch to (dark|light) theme/ })).toBeNull();
  });

  it('the sidebar toggle reports its state and calls back', () => {
    const onToggleSidebar = vi.fn();
    render(<TitleBar {...baseProps} sidebarCollapsed onToggleSidebar={onToggleSidebar} />);
    const toggle = screen.getByRole('button', { name: 'Toggle sidebar' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(onToggleSidebar).toHaveBeenCalledOnce();
  });

  it('the Query Builder toggle mirrors the sidebar toggle on the right edge', () => {
    const onToggleBuilder = vi.fn();
    render(<TitleBar {...baseProps} builderOpen onToggleBuilder={onToggleBuilder} />);
    const toggle = screen.getByRole('button', { name: /^Toggle Query Builder \(.+\)$/ });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    // Last in the bar, after Settings: the panel it opens is on that side.
    const buttons = screen.getAllByRole('button');
    expect(buttons[buttons.length - 1]).toBe(toggle);
    fireEvent.click(toggle);
    expect(onToggleBuilder).toHaveBeenCalledOnce();
  });

  it('the Query Builder toggle is disabled with no collection on Documents', () => {
    const onToggleBuilder = vi.fn();
    render(<TitleBar {...baseProps} builderAvailable={false} onToggleBuilder={onToggleBuilder} />);
    const toggle = screen.getByRole('button', { name: /^Toggle Query Builder/ }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(onToggleBuilder).not.toHaveBeenCalled();
  });

  it('the bare welcome bar has no Query Builder toggle', () => {
    render(<TitleBar {...baseProps} bare />);
    expect(screen.queryByRole('button', { name: /^Toggle Query Builder/ })).toBeNull();
  });

  it('the search field opens the palette', () => {
    const onOpenPalette = vi.fn();
    render(<TitleBar {...baseProps} onOpenPalette={onOpenPalette} />);
    const field = screen.getByRole('button', { name: 'Search collections and actions' });
    expect(field.getAttribute('data-hint-anchor')).toBe('palette.discover');
    fireEvent.click(field);
    expect(onOpenPalette).toHaveBeenCalledOnce();
  });
});
