import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { resetUiPreferences, updateUiPreferences } from '@/lib/preferences';
import { REPLAY_SPLASH_EVENT, SplashScreen } from './SplashScreen';

describe('SplashScreen', () => {
  beforeEach(() => {
    // jsdom has no 2D canvas; the particle layer is skipped without one.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });
  afterEach(() => {
    resetUiPreferences();
    vi.restoreAllMocks();
  });

  it('plays on boot and starts exiting when skipped with a click', () => {
    const { container } = render(<SplashScreen />);
    const splash = container.querySelector('.mp-splash');
    expect(splash).not.toBeNull();

    fireEvent.click(splash!);
    expect(splash).toHaveAttribute('data-exiting', 'true');
  });

  it('stays off when disabled, but can still be replayed from Settings', () => {
    updateUiPreferences({ launchAnimation: false });
    const { container } = render(<SplashScreen />);
    expect(container.querySelector('.mp-splash')).toBeNull();

    act(() => {
      window.dispatchEvent(new CustomEvent(REPLAY_SPLASH_EVENT));
    });
    expect(container.querySelector('.mp-splash')).not.toBeNull();
  });
});
