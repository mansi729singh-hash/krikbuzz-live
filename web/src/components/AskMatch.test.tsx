// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../lib/api';
import { AskMatch } from './AskMatch';

class MockSpeechRecognition {
  static instances: MockSpeechRecognition[] = [];

  public lang = '';
  public interimResults = false;
  public continuous = false;
  public maxAlternatives = 1;
  public onstart: (() => void) | null = null;
  public onresult: ((event: unknown) => void) | null = null;
  public onerror: ((event: { error: string }) => void) | null = null;
  public onend: (() => void) | null = null;
  public startCalls = 0;
  public stopCalls = 0;
  public abortCalls = 0;

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }

  start() {
    this.startCalls += 1;
    this.onstart?.();
  }

  stop() {
    this.stopCalls += 1;
    this.onend?.();
  }

  abort() {
    this.abortCalls += 1;
  }

  emitTranscript(text: string, isFinal = true) {
    this.onresult?.({
      results: {
        length: 1,
        0: {
          isFinal,
          length: 1,
          0: { transcript: text }
        }
      }
    });
  }

  emitError(error: string) {
    this.onerror?.({ error });
  }
}

class MockUtterance {
  public text: string;
  public lang = '';
  public onstart: (() => void) | null = null;
  public onend: (() => void) | null = null;
  public onerror: (() => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

describe('AskMatch with Voice Ask', () => {
  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('hides mic and speech controls in unsupported browsers and preserves typed Ask', async () => {
    vi.stubGlobal('SpeechRecognition', undefined);
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    vi.stubGlobal('speechSynthesis', undefined);

    const askSpy = vi.spyOn(apiClient, 'askMatch').mockResolvedValue({
      answer: 'R. Meher leads with 42 runs.',
      answerable: true,
      facts: [{ key: 'top_scorer', label: 'Top scorer', value: 'R. Meher (42)' }],
      source: 'template'
    });

    render(<AskMatch matchId="demo" />);

    expect(screen.queryByRole('button', { name: /voice input/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /spoken answers/i })).toBeNull();

    const input = screen.getByPlaceholderText(/ask about scores/i);
    fireEvent.change(input, { target: { value: 'Who is the top scorer?' } });
    fireEvent.click(screen.getByRole('button', { name: /^ask$/i }));

    await waitFor(() => {
      expect(screen.getByText('R. Meher leads with 42 runs.')).toBeTruthy();
    });
    expect(askSpy).toHaveBeenCalledWith('demo', 'Who is the top scorer?');
  });

  it('supports speech recognition, editable transcript, grounded submit, and stop speaking', async () => {
    const speakMock = vi.fn();
    const cancelMock = vi.fn();
    vi.stubGlobal('SpeechRecognition', MockSpeechRecognition);
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
    vi.stubGlobal('speechSynthesis', {
      speak: speakMock,
      cancel: cancelMock
    });

    const askSpy = vi.spyOn(apiClient, 'askMatch').mockResolvedValue({
      answer: 'The current run rate is 10.50.',
      answerable: true,
      facts: [{ key: 'crr', label: 'CRR', value: '10.50' }],
      source: 'ai'
    });

    const { unmount } = render(<AskMatch matchId="demo" />);

    const micBtn = screen.getByRole('button', { name: /start voice input/i });
    fireEvent.click(micBtn);

    expect(MockSpeechRecognition.instances.length).toBe(1);
    const rec = MockSpeechRecognition.instances[0];
    expect(rec.lang).toBe('en-IN');
    expect(screen.getByText(/listening \(en-in\)/i)).toBeTruthy();

    // Clicking mic again stops active session instead of starting a duplicate
    fireEvent.click(screen.getByRole('button', { name: /stop voice input/i }));
    expect(rec.stopCalls).toBe(1);
    expect(MockSpeechRecognition.instances.length).toBe(1);

    // Start again, emit transcript, verify it does NOT auto-submit and can be edited
    fireEvent.click(screen.getByRole('button', { name: /start voice input/i }));
    const rec2 = MockSpeechRecognition.instances[1];
    act(() => {
      rec2.emitTranscript('what is the run rate');
    });

    const input = screen.getByPlaceholderText(/ask about scores/i) as HTMLInputElement;
    expect(input.value).toBe('what is the run rate');
    expect(askSpy).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'What is the current run rate?' } });
    fireEvent.click(screen.getByRole('button', { name: /^ask$/i }));

    await waitFor(() => {
      expect(screen.getByText('The current run rate is 10.50.')).toBeTruthy();
    });
    expect(askSpy).toHaveBeenCalledWith('demo', 'What is the current run rate?');
    expect(speakMock).toHaveBeenCalledTimes(1);
    expect(speakMock.mock.calls[0][0].lang).toBe('en-IN');

    // Stop speaking button works
    const stopSpeakBtn = screen.getByRole('button', { name: /stop speaking/i });
    fireEvent.click(stopSpeakBtn);
    expect(cancelMock).toHaveBeenCalled();

    unmount();
    expect(cancelMock).toHaveBeenCalled();
  });

  it('handles denied microphone permission gracefully and aborts on unmount', () => {
    vi.stubGlobal('SpeechRecognition', MockSpeechRecognition);
    const cancelMock = vi.fn();
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
    vi.stubGlobal('speechSynthesis', {
      speak: vi.fn(),
      cancel: cancelMock
    });

    const { unmount } = render(<AskMatch matchId="demo" />);

    fireEvent.click(screen.getByRole('button', { name: /start voice input/i }));
    const rec = MockSpeechRecognition.instances[0];

    act(() => {
      rec.emitError('not-allowed');
    });

    expect(screen.getByText(/microphone permission was denied/i)).toBeTruthy();
    expect(screen.queryByText(/listening \(en-in\)/i)).toBeNull();

    // Start again and unmount while listening -> verifies abort cleanup
    fireEvent.click(screen.getByRole('button', { name: /start voice input/i }));
    const rec2 = MockSpeechRecognition.instances[1];
    unmount();
    expect(rec2.abortCalls).toBe(1);
  });
});
