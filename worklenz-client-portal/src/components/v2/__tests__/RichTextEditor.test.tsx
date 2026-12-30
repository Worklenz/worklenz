import { StrictMode } from 'react';
import { render, screen } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';
import i18n from '@/i18n';

vi.unmock('@/components/v2/RichTextEditor');

let latestEditor: Editor | null = null;

vi.mock('@tiptap/react', async importOriginal => {
  const actual = await importOriginal<typeof import('@tiptap/react')>();
  return {
    ...actual,
    useEditor: (...args: Parameters<typeof actual.useEditor>) => {
      const editor = actual.useEditor(...args);
      if (editor) latestEditor = editor;
      return editor;
    },
  };
});

import { RichTextEditor } from '../RichTextEditor';

const renderWithProviders = (ui: React.ReactElement) =>
  render(
    <I18nextProvider i18n={i18n}>
      <ConfigProvider theme={{ token: { motion: false } }}>{ui}</ConfigProvider>
    </I18nextProvider>
  );

describe('RichTextEditor', () => {
  beforeEach(() => {
    latestEditor = null;
  });

  it('does not crash when TipTap destroys an uncontrolled editor before placeholder updates', () => {
    const onChange = vi.fn();
    const { rerender } = renderWithProviders(
      <RichTextEditor
        value=""
        onChange={onChange}
        placeholder="Reply to the team…"
        ariaLabel="Message"
      />
    );

    expect(latestEditor).not.toBeNull();
    latestEditor!.destroy();
    expect(latestEditor!.isDestroyed).toBe(true);
    expect(latestEditor!.extensionManager).toBeNull();

    expect(() => {
      rerender(
        <I18nextProvider i18n={i18n}>
          <ConfigProvider theme={{ token: { motion: false } }}>
            <RichTextEditor
              value=""
              onChange={onChange}
              placeholder="Write to your colleagues…"
              ariaLabel="Message"
            />
          </ConfigProvider>
        </I18nextProvider>
      );
    }).not.toThrow();
  });

  it('does not crash when TipTap destroys the editor before effects run on prop updates', () => {
    const onChange = vi.fn();
    const { rerender } = renderWithProviders(
      <RichTextEditor
        value="<p>Initial draft</p>"
        controlled
        onChange={onChange}
        placeholder="Reply to the team…"
        ariaLabel="Message"
        mentionOptions={[{ id: 'u1', name: 'Alex' }]}
      />
    );

    expect(latestEditor).not.toBeNull();
    latestEditor!.destroy();
    expect(latestEditor!.isDestroyed).toBe(true);
    expect(latestEditor!.extensionManager).toBeNull();

    // Every effect (controlled sync, clearContent, setEditable, placeholder update, mention cleanup)
    // runs while `editor` is still the destroyed instance.
    expect(() => {
      rerender(
        <I18nextProvider i18n={i18n}>
          <ConfigProvider theme={{ token: { motion: false } }}>
            <RichTextEditor
              value=""
              controlled
              disabled
              onChange={onChange}
              placeholder="Write to your colleagues…"
              ariaLabel="Message"
              mentionOptions={[]}
            />
          </ConfigProvider>
        </I18nextProvider>
      );
    }).not.toThrow();
  });

  it('mounts cleanly under React StrictMode without throwing on destroyed instances', () => {
    const onChange = vi.fn();
    expect(() => {
      renderWithProviders(
        <StrictMode>
          <RichTextEditor
            value=""
            onChange={onChange}
            placeholder="Reply to the team…"
            ariaLabel="Message"
          />
        </StrictMode>
      );
    }).not.toThrow();

    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
  });

  it('updates the placeholder extension and DOM attribute when placeholder prop changes', () => {
    const onChange = vi.fn();
    const { rerender, container } = renderWithProviders(
      <RichTextEditor
        value=""
        onChange={onChange}
        placeholder="Reply to the team…"
        ariaLabel="Message"
      />
    );

    expect(container.querySelector('[data-placeholder="Reply to the team…"]')).not.toBeNull();

    rerender(
      <I18nextProvider i18n={i18n}>
        <ConfigProvider theme={{ token: { motion: false } }}>
          <RichTextEditor
            value=""
            onChange={onChange}
            placeholder="Write to your colleagues…"
            ariaLabel="Message"
          />
        </ConfigProvider>
      </I18nextProvider>
    );

    expect(container.querySelector('[data-placeholder="Write to your colleagues…"]')).not.toBeNull();
  });
});
