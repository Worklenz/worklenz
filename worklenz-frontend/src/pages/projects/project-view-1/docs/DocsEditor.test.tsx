import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import userEvent from '@testing-library/user-event';
import { Editor as TiptapEditor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { projectCommentsApiService } from '@/api/projects/comments/project-comments.api.service';
import { tasksApiService } from '@/api/tasks/tasks.api.service';
import { loadMentionItems } from './docs-mentions';
import { mentionStore } from './mention-store';
import { EMPTY_MENTIONS } from '@/types/project/project-documents.types';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ISectionDocument } from '@/types/project/project-documents.types';
import DocsEditor from './DocsEditor';
import { releaseDocsEditors } from './docs-editor-release';

// Like i18next, `t` keeps its identity; a new one each render would loop the editor effect.
vi.mock('react-i18next', () => {
  const t = (_key: string, options: { defaultValue: string }) => options.defaultValue;
  return { useTranslation: () => ({ t }) };
});
vi.mock('@/api/projects/comments/project-comments.api.service', () => ({ projectCommentsApiService: { getMentionMembers: vi.fn() } }));
vi.mock('@/api/tasks/tasks.api.service', () => ({ tasksApiService: { searchTask: vi.fn() } }));
// jsdom has no layout. Keep selection-driven visibility while omitting floating-ui positioning.
vi.mock('@tiptap/react/menus', async () => {
  const { useSyncExternalStore } = await import('react');
  return { BubbleMenu: ({ editor, children }: { editor: TiptapEditor; children: import('react').ReactNode }) => {
    const isVisible = useSyncExternalStore(callback => {
      editor.on('selectionUpdate', callback);
      editor.on('transaction', callback);
      return () => { editor.off('selectionUpdate', callback); editor.off('transaction', callback); };
    }, () => !editor.state.selection.empty);
    return isVisible ? <div>{children}</div> : null;
  } };
});
vi.mock('./extensions/member-mention', async () => {
  const { Node } = await import('@tiptap/core');
  return { MemberMention: Node.create({ name: 'memberMention', group: 'inline', inline: true, atom: true, addAttributes: () => ({ id: { default: null } }), renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes, '@member'] }) };
});
vi.mock('./extensions/task-mention', async () => {
  const { Node } = await import('@tiptap/core');
  return { TaskMention: Node.create({ name: 'taskMention', group: 'inline', inline: true, atom: true, addAttributes: () => ({ id: { default: null } }), renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes, '#task'] }) };
});

const onContentChange = vi.fn();
const ExampleDocument = ({ dark, initialContent }: { dark: boolean; initialContent?: ISectionDocument }) => {
  const [content, setContent] = useState<ISectionDocument>(initialContent || {
    version: 1,
    sections: [{ id: 'paragraph-1', type: 'paragraph', content: [{ type: 'text', text: 'Project goals' }] }],
  });
  return (
    <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm }}>
      <DocsEditor
        documentId="document-1"
        projectId="project-1"
        title="Project brief"
        content={content}
        saveState="saved"
        updatedByName={null}
        conflictByName={null}
        onTitleChange={vi.fn()}
        onContentChange={next => { onContentChange(next); setContent(next); }}
        onReload={vi.fn()}
        onRetry={vi.fn()}
      />
    </ConfigProvider>
  );
};

beforeEach(() => {
  localStorage.clear();
  onContentChange.mockReset();
  mentionStore.set(EMPTY_MENTIONS);
  vi.mocked(projectCommentsApiService.getMentionMembers).mockReset();
  vi.mocked(projectCommentsApiService.getMentionMembers).mockResolvedValue({ done: true, body: [{ id: 'member-1', name: 'Alice', role: <span /> }] });
  vi.mocked(tasksApiService.searchTask).mockReset();
  vi.mocked(tasksApiService.searchTask).mockResolvedValue({ done: true, body: [{ value: 'task-1', label: 'Fix login', task_key: 'PROJ-123' }] });
  vi.spyOn(window, 'getSelection').mockImplementation(() => document.getSelection());
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('retains all existing block content, IDs, formatting, and mentions when editing a loaded page', () => {
  const initialContent: ISectionDocument = { version: 1, sections: [
    { id: crypto.randomUUID(), type: 'paragraph', content: [{ type: 'text', text: 'Original' }] },
    { id: crypto.randomUUID(), type: 'heading', level: 2, content: [{ type: 'text', text: 'Heading' }] },
    { id: crypto.randomUUID(), type: 'quote', content: [{ type: 'text', text: 'Quoted', marks: [{ type: 'italic' }] }] },
    { id: crypto.randomUUID(), type: 'bulletList', items: [{ id: crypto.randomUUID(), content: [{ type: 'memberMention', attrs: { id: crypto.randomUUID() } }] }] },
    { id: crypto.randomUUID(), type: 'numberedList', items: [{ id: crypto.randomUUID(), content: [{ type: 'taskMention', attrs: { id: crypto.randomUUID() } }] }] },
    { id: crypto.randomUUID(), type: 'checklist', items: [{ id: crypto.randomUUID(), checked: true, content: [{ type: 'text', text: 'Done', marks: [{ type: 'bold' }] }] }] },
    { id: crypto.randomUUID(), type: 'code', text: 'const a = 1;\n\nconst b = 2;' },
    { id: crypto.randomUUID(), type: 'divider' },
  ] };
  render(<ExampleDocument dark={false} initialContent={initialContent} />);
  const body = screen.getByLabelText('Page content');
  const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
  act(() => { editor.commands.insertContentAt(1, 'Updated '); });
  expect(onContentChange).toHaveBeenLastCalledWith({ ...initialContent, sections: [
    { ...initialContent.sections[0], content: [{ type: 'text', text: 'Updated Original' }] },
    ...initialContent.sections.slice(1),
  ] });
});

describe.each([false, true])('docs formatting with dark theme = %s', dark => {
  it('splits paragraphs, merges empty paragraphs, and undoes across blocks in one editor', () => {
    render(<ExampleDocument dark={dark} />);
    const body = screen.getByLabelText('Page content');
    const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
    act(() => { editor.commands.focus('end'); });
    fireEvent.keyDown(body, { key: 'Enter' });
    expect(body.querySelectorAll('p')).toHaveLength(2);
    expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(1);
    act(() => { editor.view.dispatch(closeHistory(editor.state.tr)); });
    fireEvent.keyDown(body, { key: 'Backspace' });
    expect(body.querySelectorAll('p')).toHaveLength(1);
    act(() => { editor.commands.undo(); });
    expect(body.querySelectorAll('p')).toHaveLength(2);
    act(() => { editor.commands.undo(); });
    expect(body.querySelectorAll('p')).toHaveLength(1);
    expect(body).toHaveTextContent('Project goals');
    expect(screen.queryByRole('button', { name: 'Add a section' })).not.toBeInTheDocument();
  });

  it('formats a selection spanning paragraphs and preserves it through parent updates', () => {
    render(<ExampleDocument dark={dark} />);
    const body = screen.getByLabelText('Page content');
    const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
    act(() => {
      editor.commands.setContent('<p>First paragraph</p><p>Second paragraph</p>');
      editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 });
      editor.commands.toggleBold();
    });
    expect(body.querySelectorAll('strong')).toHaveLength(2);
    expect(editor.state.selection.empty).toBe(false);
    act(() => { editor.commands.undo(); });
    expect(body.querySelectorAll('strong')).toHaveLength(0);
    expect(body.querySelectorAll('p')).toHaveLength(2);
  });

  it('continues lists and exits an empty item with Enter', async () => {
    render(<ExampleDocument dark={dark} />);
    const body = screen.getByLabelText('Page content');
    const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
    act(() => { editor.chain().focus('end').toggleBulletList().run(); });
    fireEvent.keyDown(body, { key: 'Enter' });
    expect(body.querySelectorAll('li')).toHaveLength(2);
    fireEvent.keyDown(body, { key: 'Enter' });
    expect(body.querySelectorAll('li')).toHaveLength(1);
    expect(body.lastElementChild?.tagName).toBe('P');
    await waitFor(() => expect(body).toHaveFocus());
  });

  it('appends a paragraph below a final non-text block', () => {
    render(<ExampleDocument dark={dark} initialContent={{ version: 1, sections: [{ id: crypto.randomUUID(), type: 'divider' }] }} />);
    const body = screen.getByLabelText('Page content');
    fireEvent.click(screen.getByRole('button', { name: 'Continue writing' }));
    expect(body.lastElementChild?.tagName).toBe('P');
    expect(body.querySelectorAll('p')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Continue writing' }));
    expect(body.querySelectorAll('p')).toHaveLength(1);
  });

  it('starts a new paragraph below existing text and reuses the empty trailing paragraph', async () => {
    render(<ExampleDocument dark={dark} />);
    const body = screen.getByLabelText('Page content');
    fireEvent.click(screen.getByRole('button', { name: 'Continue writing' }));
    expect(body.querySelectorAll('p')).toHaveLength(2);
    expect(body.lastElementChild?.textContent).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Continue writing' }));
    expect(body.querySelectorAll('p')).toHaveLength(2);
    await waitFor(() => expect(body).toHaveFocus());
  });

  it('pastes multiple paragraphs into a single undo history', () => {
    render(<ExampleDocument dark={dark} />);
    const body = screen.getByLabelText('Page content');
    const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
    act(() => {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      editor.view.pasteHTML('<p>Pasted first</p><p>Pasted second</p>', new Event('paste') as ClipboardEvent);
    });
    expect(body).toHaveTextContent('Pasted first');
    expect(body).toHaveTextContent('Pasted second');
    act(() => { editor.commands.undo(); });
    expect(body).toHaveTextContent('Project goals');
    expect(body).not.toHaveTextContent('Pasted first');
    expect(body).not.toHaveTextContent('Pasted second');
  });

  it('inserts every existing block type through the contextual insert menu', async () => {
    render(<ExampleDocument dark={dark} />);
    const body = screen.getByLabelText('Page content');
    act(() => { body.focus(); });
    expect(onContentChange).not.toHaveBeenCalled();
    for (const label of ['Heading 1', 'Heading 2', 'Heading 3', 'Bullet list', 'Numbered list', 'To-do list', 'Quote', 'Code', 'Divider', 'Paragraph']) {
      fireEvent.click(screen.getByRole('button', { name: 'Insert block' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: label }));
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    }
    const saved = onContentChange.mock.lastCall?.[0] as ISectionDocument;
    expect(saved.sections.map(section => section.type)).toEqual(['paragraph', 'heading', 'heading', 'heading', 'bulletList', 'numberedList', 'checklist', 'quote', 'code', 'divider', 'paragraph', 'paragraph']);
    expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(1);
  });

  it('moves and duplicates blocks, keeping unique IDs, and can delete a selected divider', async () => {
    render(<ExampleDocument dark={dark} initialContent={{ version: 1, sections: [
      { id: crypto.randomUUID(), type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
      { id: crypto.randomUUID(), type: 'paragraph', content: [{ type: 'text', text: 'Second' }] },
      { id: crypto.randomUUID(), type: 'divider' },
    ] }} />);
    const body = screen.getByLabelText('Page content');
    const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
    act(() => { body.focus(); editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1); });
    const action = async (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Block actions' }));
      fireEvent.click(await screen.findByRole('menuitem', { name }));
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    };
    await action('Move up');
    expect(body.firstElementChild).toHaveTextContent('Second');
    await action('Move down');
    expect(body.firstElementChild).toHaveTextContent('First');
    await action('Duplicate');
    expect(body.querySelectorAll('p')).toHaveLength(3);
    const saved = onContentChange.mock.lastCall?.[0] as ISectionDocument;
    expect(new Set(saved.sections.map(section => section.id)).size).toBe(saved.sections.length);
    act(() => { editor.commands.setNodeSelection(editor.state.doc.content.size - 1); });
    await action('Delete');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(body.querySelector('hr')).toBeNull());
  });

  it('edits checklists with a keyboard-accessible checkbox and retains checked state on save', () => {
    render(<ExampleDocument dark={dark} initialContent={{ version: 1, sections: [{ id: crypto.randomUUID(), type: 'checklist', items: [{ id: crypto.randomUUID(), checked: true, content: [{ type: 'text', text: 'Ship it' }] }] }] }} />);
    const checkbox = screen.getByRole('checkbox', { name: 'Toggle to-do' });
    expect(checkbox).toBeChecked();
    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();
    expect(onContentChange).toHaveBeenLastCalledWith(expect.objectContaining({ sections: [expect.objectContaining({ type: 'checklist', items: [expect.objectContaining({ checked: false })] })] }));
    const body = screen.getByLabelText('Page content');
    const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
    act(() => { editor.chain().focus('end').updateAttributes('taskItem', { checked: true }).run(); });
    fireEvent.keyDown(body, { key: 'Enter' });
    expect(screen.getAllByRole('checkbox', { name: 'Toggle to-do' })).toHaveLength(2);
    expect(screen.getAllByRole('checkbox', { name: 'Toggle to-do' })[0]).toBeChecked();
    expect(screen.getAllByRole('checkbox', { name: 'Toggle to-do' })[1]).not.toBeChecked();
    fireEvent.keyDown(body, { key: 'Enter' });
    expect(screen.getAllByRole('checkbox', { name: 'Toggle to-do' })).toHaveLength(1);
    expect(body.lastElementChild?.tagName).toBe('P');
  });

  it('formats text and converts between bullet lists, numbered lists, and paragraphs', async () => {
    render(<ExampleDocument dark={dark} />);
    const toolbar = within(screen.getAllByRole('toolbar', { name: 'Formatting' })[0]);
    expect(toolbar.getByRole('button', { name: 'Bold' })).toBeDisabled();

    const body = screen.getByLabelText('Page content');
    act(() => { body.focus(); });
    await waitFor(() => expect(toolbar.getByRole('button', { name: 'Bold' })).toBeEnabled());

    // Select the text using the browser selection, then apply inline formatting through the toolbar.
    act(() => {
      const range = document.createRange();
      range.selectNodeContents(body.querySelector('p')!);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await waitFor(() => expect(screen.getAllByRole('toolbar', { name: 'Formatting' }).length).toBeGreaterThan(1));
    fireEvent.mouseDown(toolbar.getByRole('button', { name: 'Bold' }));
    fireEvent.click(toolbar.getByRole('button', { name: 'Bold' }));
    await waitFor(() => expect(body.querySelector('strong')).toHaveTextContent('Project goals'));
    const floatingToolbar = within(screen.getAllByRole('toolbar', { name: 'Formatting' })[1]);
    fireEvent.mouseDown(floatingToolbar.getByRole('button', { name: 'Italic' }));
    fireEvent.click(floatingToolbar.getByRole('button', { name: 'Italic' }));
    await waitFor(() => expect(body.querySelector('em')).toHaveTextContent('Project goals'));

    expect(floatingToolbar.getByRole('button', { name: 'Numbered list' })).toBeEnabled();
    fireEvent.click(floatingToolbar.getByRole('button', { name: 'Bullet list' }));
    await waitFor(() => expect(within(body).getByRole('listitem')).toHaveTextContent('Project goals'));
    await waitFor(() => expect(body).toHaveFocus());
    expect(toolbar.getByRole('button', { name: 'Bullet list' })).toHaveAttribute('aria-pressed', 'true');
    expect(body.querySelector('strong')).toHaveTextContent('Project goals');

    act(() => {
      const range = document.createRange();
      range.selectNodeContents(body.querySelector('p')!);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await waitFor(() => expect(screen.getAllByRole('toolbar', { name: 'Formatting' }).length).toBeGreaterThan(1));
    const listToolbar = within(screen.getAllByRole('toolbar', { name: 'Formatting' })[1]);
    expect(listToolbar.getByRole('button', { name: 'Bullet list' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(listToolbar.getByRole('button', { name: 'Numbered list' }));
    await waitFor(() => expect(toolbar.getByRole('button', { name: 'Numbered list' })).toHaveAttribute('aria-pressed', 'true'));
    expect(body.querySelector('ol > li')).toHaveTextContent('Project goals');

    fireEvent.click(toolbar.getByRole('button', { name: 'Numbered list' }));
    await waitFor(() => expect(within(body).queryByRole('listitem')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByLabelText('Page content')).toHaveFocus());
    expect(screen.getByLabelText('Page content').querySelector('strong')).toHaveTextContent('Project goals');
    expect(screen.getByLabelText('Page content').querySelector('em')).toHaveTextContent('Project goals');
  });
});


describe('member and task suggestions', () => {
  it('shows only members for @ and only matching tasks for #, and inserts the selected task', async () => {
    render(<ExampleDocument dark={false} />);
    const body = screen.getByLabelText('Page content');
    const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
    act(() => {
      body.focus();
      editor.commands.setContent('<p>@Ali</p>');
      editor.commands.focus('end');
    });
    await screen.findByRole('option', { name: 'Alice' });
    expect(tasksApiService.searchTask).not.toHaveBeenCalled();
    onContentChange.mockImplementation(() => {
      expect(mentionStore.get().members['member-1']).toMatchObject({ name: 'Alice', unavailable: false });
    });
    fireEvent.keyDown(body, { key: 'Enter' });
    await waitFor(() => expect(onContentChange).toHaveBeenLastCalledWith({
      version: 1,
      sections: [{ id: expect.any(String), type: 'paragraph', content: [
        { type: 'memberMention', attrs: { id: 'member-1' } },
        { type: 'text', text: ' ' },
      ] }],
    }));

    act(() => {
      editor.commands.setContent('<p>#PROJ-123</p>');
      editor.commands.focus('end');
    });
    const task = await screen.findByRole('option', { name: 'Fix login PROJ-123' });
    expect(screen.queryByRole('option', { name: 'Alice' })).not.toBeInTheDocument();
    expect(tasksApiService.searchTask).toHaveBeenLastCalledWith(expect.any(String), 'project-1', 'PROJ-123');
    onContentChange.mockImplementation(() => {
      expect(mentionStore.get().tasks['task-1']).toMatchObject({ name: 'Fix login', task_key: 'PROJ-123', unavailable: false });
    });
    fireEvent.click(task);
    await waitFor(() => expect(onContentChange).toHaveBeenLastCalledWith({
      version: 1,
      sections: [{ id: expect.any(String), type: 'paragraph', content: [
        { type: 'taskMention', attrs: { id: 'task-1' } },
        { type: 'text', text: ' ' },
      ] }],
    }));
  });

  it.each(['PROJ-123', '123', 'Fix login'])('searches tasks by %s without loading members', async query => {
    const members = { current: [] };
    const items = await loadMentionItems('project-1', query, members, 'Members', 'Tasks', 'task');
    expect(projectCommentsApiService.getMentionMembers).not.toHaveBeenCalled();
    expect(tasksApiService.searchTask).toHaveBeenCalledWith(expect.any(String), 'project-1', query);
    expect(items).toEqual([{ id: 'task:task-1', entityId: 'task-1', kind: 'task', label: 'Fix login', detail: 'PROJ-123', group: 'Tasks' }]);
  });

  it('handles failed member and task searches without an unhandled rejection', async () => {
    vi.mocked(projectCommentsApiService.getMentionMembers).mockRejectedValue(new Error('offline'));
    vi.mocked(tasksApiService.searchTask).mockRejectedValue(new Error('offline'));
    await expect(loadMentionItems('project-1', '', { current: [] }, 'Members', 'Tasks', 'member')).resolves.toEqual([]);
    await expect(loadMentionItems('project-1', '', { current: [] }, 'Members', 'Tasks', 'task')).resolves.toEqual([]);
  });
});

const emptyPage: ISectionDocument = { version: 1, sections: [] };
const editorForBody = () => (screen.getByLabelText('Page content') as HTMLElement & { editor: TiptapEditor }).editor;
const typeIntoEditor = (editor: TiptapEditor, text: string) => {
  for (const character of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp('handleTextInput', handler => handler(editor.view, from, to, character, () => editor.state.tr.insertText(character, from, to)));
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(character, from, to));
  }
};

describe.each([false, true])('phase 2 writing with dark theme = %s', dark => {
  it('searches slash commands, selects with arrows and Enter, and exposes the active option', async () => {
    render(<ExampleDocument dark={dark} initialContent={emptyPage} />);
    const body = screen.getByLabelText('Page content');
    const editor = editorForBody();
    act(() => { body.focus(); editor.commands.insertContent('/'); });
    const slashMenu = await screen.findByRole('listbox', { name: 'Insert block' });
    for (const group of ['Text', 'Lists', 'Blocks']) {
      expect(within(slashMenu).getByText(group)).toBeInTheDocument();
    }
    expect(slashMenu.querySelectorAll('.docs-block-menu-icon')).toHaveLength(11);
    // Compare the two entry points so block labels and icons cannot drift apart.
    fireEvent.click(screen.getByRole('button', { name: 'Insert block' }));
    const insertMenu = await screen.findByRole('menu');
    expect(within(insertMenu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(
      within(slashMenu).getAllByRole('option').map(item => item.textContent)
    );
    expect(within(insertMenu).getAllByRole('menuitem').map(item => item.querySelector('svg')?.getAttribute('data-icon'))).toEqual(
      within(slashMenu).getAllByRole('option').map(item => item.querySelector('svg')?.getAttribute('data-icon'))
    );
    fireEvent.click(screen.getByRole('button', { name: 'Insert block' }));
    expect(screen.getByRole('option', { name: 'Paragraph' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(body, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: 'Heading 1' })).toHaveAttribute('aria-selected', 'true');
    expect(body.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'Heading 1' }).id);
    fireEvent.keyDown(body, { key: 'ArrowUp' });
    fireEvent.keyDown(body, { key: 'ArrowUp' });
    expect(screen.getByRole('option', { name: 'Callout' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(body, { key: 'Enter' });
    await waitFor(() => expect(body.querySelector('aside[data-type="callout"]')).not.toBeNull());
    expect(body).not.toHaveTextContent('/');
    expect(onContentChange.mock.lastCall?.[0]).toMatchObject({ version: 2, sections: [{ type: 'callout' }] });
    expect(screen.queryByRole('listbox', { name: 'Insert block' })).not.toBeInTheDocument();
    expect(body).not.toHaveAttribute('aria-controls');
    act(() => { editor.commands.undo(); });
    expect(body).toHaveTextContent('/');
  });

  it('filters commands and converts without leaving the search query in the document', async () => {
    render(<ExampleDocument dark={dark} initialContent={emptyPage} />);
    const body = screen.getByLabelText('Page content');
    act(() => { body.focus(); editorForBody().commands.insertContent('/heading 2'); });
    const option = await screen.findByRole('option', { name: 'Heading 2' });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.click(option);
    await waitFor(() => expect(body.querySelector('h2')).not.toBeNull());
    expect(body.textContent).toBe('');
    expect(tasksApiService.searchTask).not.toHaveBeenCalled();
    expect(projectCommentsApiService.getMentionMembers).not.toHaveBeenCalled();
  });

  it('shows an empty result state, keeps Enter safe, and dismisses with Escape or an outside click', async () => {
    render(<ExampleDocument dark={dark} initialContent={emptyPage} />);
    const body = screen.getByLabelText('Page content');
    const editor = editorForBody();
    act(() => { body.focus(); editor.commands.insertContent('/no-such-command'); });
    await screen.findByText('No matching commands');
    expect(screen.getByText('No matching commands')).toHaveAttribute('role', 'status');
    fireEvent.keyDown(body, { key: 'Enter' });
    expect(body.querySelectorAll('p')).toHaveLength(1);
    fireEvent.keyDown(body, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(body).toHaveTextContent('/no-such-command');
    act(() => { editor.commands.setContent('<p>/quote</p>'); editor.commands.focus('end'); });
    await screen.findByRole('option', { name: 'Quote' });
    fireEvent.pointerDown(screen.getByLabelText('Page title'));
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    expect(body).toHaveTextContent('/quote');
  });

  it('does not capture Enter during IME composition or open commands inside code', async () => {
    render(<ExampleDocument dark={dark} initialContent={emptyPage} />);
    const body = screen.getByLabelText('Page content');
    const editor = editorForBody();
    act(() => { body.focus(); editor.commands.insertContent('/heading'); });
    await screen.findByRole('option', { name: 'Heading 1' });
    fireEvent.compositionStart(body);
    fireEvent.keyDown(body, { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(body.querySelector('h1')).toBeNull();
    expect(body).toHaveTextContent('/heading');
    fireEvent.compositionEnd(body);
    act(() => { editor.commands.setContent('<pre><code>/heading</code></pre>'); editor.commands.focus('end'); });
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    expect(body.querySelector('pre')).toHaveTextContent('/heading');
  });

  it.each([['- ', 'bulletList'], ['1. ', 'orderedList'], ['[] ', 'taskList'], ['## ', 'heading']])('recognizes the %s shortcut without triggering a mention', async (shortcut, type) => {
    render(<ExampleDocument dark={dark} initialContent={emptyPage} />);
    const body = screen.getByLabelText('Page content');
    const editor = editorForBody();
    act(() => { body.focus(); typeIntoEditor(editor, shortcut); });
    expect(editor.state.doc.firstChild?.type.name).toBe(type);
    if (type === 'heading') expect(editor.state.doc.firstChild?.attrs.level).toBe(2);
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    expect(body.textContent).toBe('');
  });

  it.each(['bulletList', 'numberedList', 'checklist'] as const)('indents and outdents %s with Tab and preserves the saved tree', type => {
    const initial: ISectionDocument = { version: 1, sections: [{ id: crypto.randomUUID(), type, items: [
      { id: crypto.randomUUID(), content: [{ type: 'text', text: 'Parent' }] },
      { id: crypto.randomUUID(), content: [{ type: 'text', text: 'Child' }] },
    ] }] };
    render(<ExampleDocument dark={dark} initialContent={initial} />);
    const body = screen.getByLabelText('Page content');
    const editor = editorForBody();
    act(() => { body.focus(); editor.commands.setTextSelection(editor.state.doc.content.size - 3); });
    fireEvent.keyDown(body, { key: 'Tab' });
    expect(body.querySelector('li li')).toHaveTextContent('Child');
    const saved = onContentChange.mock.lastCall?.[0] as ISectionDocument;
    expect(saved.version).toBe(2);
    expect(saved.sections[0]).toMatchObject({ type, items: [{ children: [{ type, items: [{ content: [{ text: 'Child' }] }] }] }] });
    act(() => { editor.view.dispatch(closeHistory(editor.state.tr)); });
    fireEvent.keyDown(body, { key: 'Tab', shiftKey: true });
    expect(body.querySelector('li ul, li ol')).toBeNull();
    expect(body.querySelectorAll('li')).toHaveLength(2);
    act(() => { editor.commands.undo(); });
    expect(body.querySelector('li li')).toHaveTextContent('Child');
  });

  it('shows actions for the hovered block and preserves text when turning it into a heading', async () => {
    render(<ExampleDocument dark={dark} initialContent={{ version: 1, sections: [
      { id: crypto.randomUUID(), type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
      { id: crypto.randomUUID(), type: 'paragraph', content: [{ type: 'text', text: 'Hovered', marks: [{ type: 'bold' }] }] },
    ] }} />);
    const body = screen.getByLabelText('Page content');
    act(() => { body.focus(); });
    fireEvent.pointerMove(body.querySelectorAll('p')[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Block actions' }));
    await userEvent.hover(await screen.findByText('Turn into'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Heading 2' }));
    await waitFor(() => expect(body.querySelector('h2 strong')).toHaveTextContent('Hovered'));
    expect(body.querySelector('p')).toHaveTextContent('First');
    expect(body.querySelectorAll('h2')).toHaveLength(1);
  });

  it('unmounts the editor synchronously before a route change', () => {
    render(<ExampleDocument dark={dark} />);
    expect(screen.getByLabelText('Page content')).toBeInTheDocument();
    act(() => { releaseDocsEditors(); });
    expect(screen.queryByLabelText('Page content')).not.toBeInTheDocument();
  });

  it('follows the hovered block after the editor loses focus', async () => {
    render(<ExampleDocument dark={dark} initialContent={{ version: 1, sections: [
      { id: crypto.randomUUID(), type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
      { id: crypto.randomUUID(), type: 'paragraph', content: [{ type: 'text', text: 'Hovered', marks: [{ type: 'bold' }] }] },
    ] }} />);
    const body = screen.getByLabelText('Page content');
    act(() => { body.focus(); });
    fireEvent.blur(body);
    fireEvent.pointerMove(body.querySelectorAll('p')[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Block actions' }));
    await userEvent.hover(await screen.findByText('Turn into'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Heading 2' }));
    await waitFor(() => expect(body.querySelector('h2 strong')).toHaveTextContent('Hovered'));
    expect(body.querySelector('p')).toHaveTextContent('First');
  });

  it('reorders blocks using the drag handle without copying or dropping content', () => {
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();
    render(<ExampleDocument dark={dark} initialContent={{ version: 1, sections: [
      { id: firstId, type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
      { id: secondId, type: 'paragraph', content: [{ type: 'text', text: 'Second' }] },
    ] }} />);
    const body = screen.getByLabelText('Page content');
    act(() => { body.focus(); editorForBody().commands.setTextSelection(editorForBody().state.doc.child(0).nodeSize + 1); });
    const store = new Map<string, string>();
    const dataTransfer = { types: [] as string[], effectAllowed: '', dropEffect: '', setData: (type: string, value: string) => { store.set(type, value); dataTransfer.types.push(type); }, getData: (type: string) => store.get(type) || '' };
    fireEvent.dragStart(screen.getByRole('button', { name: 'Block actions' }), { dataTransfer });
    fireEvent.dragOver(body.firstElementChild!, { dataTransfer, clientY: -1 });
    fireEvent.drop(body.firstElementChild!, { dataTransfer, clientY: -1 });
    expect(body.querySelectorAll('p')[0]).toHaveTextContent('Second');
    expect(body.querySelectorAll('p')[1]).toHaveTextContent('First');
    expect((onContentChange.mock.lastCall?.[0] as ISectionDocument).sections.map(section => section.id)).toEqual([secondId, firstId]);
  });
});

it('keeps version 2 after removing advanced content so older tabs cannot overwrite it', () => {
  render(<ExampleDocument dark={false} initialContent={{ version: 2, sections: [{ id: crypto.randomUUID(), type: 'callout', content: [{ type: 'text', text: 'Note' }] }] }} />);
  act(() => { editorForBody().commands.setContent('<p>Plain paragraph</p>'); });
  expect(onContentChange.mock.lastCall?.[0]).toMatchObject({ version: 2, sections: [{ type: 'paragraph' }] });
});

it('opens block actions from the editor with Shift+F10', async () => {
  // Ant Design filters keyboard targets by layout visibility, which jsdom does not calculate.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 30));
  render(<ExampleDocument dark={false} />);
  const body = screen.getByLabelText('Page content');
  act(() => { body.focus(); });
  fireEvent.keyDown(body, { key: 'F10', shiftKey: true });
  await screen.findByRole('menuitem', { name: 'Duplicate' });
  await waitFor(() => expect(screen.getByRole('menu')).toContainElement(document.activeElement as HTMLElement));
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Home', keyCode: 36, which: 36 });
  await waitFor(() => expect(document.activeElement).toHaveTextContent('Turn into'));
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown', keyCode: 40, which: 40 });
  await waitFor(() => expect(document.activeElement).toHaveTextContent('Duplicate'));
  fireEvent.keyDown(document.activeElement!, { key: 'Enter', keyCode: 13, which: 13 });
  await waitFor(() => expect(body.querySelectorAll('p')).toHaveLength(2));
});

it('ignores a drag from another editor instance and clears its drop indicator', () => {
  const firstId = crypto.randomUUID();
  const secondId = crypto.randomUUID();
  render(<ExampleDocument dark={false} initialContent={{ version: 1, sections: [
    { id: firstId, type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
    { id: secondId, type: 'paragraph', content: [{ type: 'text', text: 'Second' }] },
  ] }} />);
  const body = screen.getByLabelText('Page content');
  const dataTransfer = { types: ['application/x-worklenz-doc-block'], dropEffect: '', getData: () => JSON.stringify({ session: 'another-editor', blockId: secondId }) };
  fireEvent.dragOver(body.firstElementChild!, { dataTransfer });
  expect(document.querySelector('[data-docs-drop]')).not.toBeNull();
  fireEvent.drop(body.firstElementChild!, { dataTransfer });
  expect(document.querySelector('[data-docs-drop]')).toBeNull();
  expect(body.querySelectorAll('p')[0]).toHaveTextContent('First');
  expect(body.querySelectorAll('p')[1]).toHaveTextContent('Second');
  expect(onContentChange).not.toHaveBeenCalled();
});

it('treats @ and # inside code as plain text without fetching mention suggestions', () => {
  render(<ExampleDocument dark={false} initialContent={{ version: 1, sections: [{ id: crypto.randomUUID(), type: 'code', text: '' }] }} />);
  const body = screen.getByLabelText('Page content');
  act(() => { body.focus(); editorForBody().chain().focus('end').insertContent('@Ali #PROJ-123').run(); });
  expect(body.querySelector('pre')).toHaveTextContent('@Ali #PROJ-123');
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  expect(projectCommentsApiService.getMentionMembers).not.toHaveBeenCalled();
  expect(tasksApiService.searchTask).not.toHaveBeenCalled();
});

it('preserves existing text to the right of a slash command at the start of a paragraph', async () => {
  render(<ExampleDocument dark={false} />);
  const body = screen.getByLabelText('Page content');
  const editor = editorForBody();
  act(() => { body.focus(); editor.commands.setTextSelection(1); editor.commands.insertContent('/heading 2'); });
  await screen.findByRole('option', { name: 'Heading 2' });
  fireEvent.keyDown(body, { key: 'Enter' });
  await waitFor(() => expect(body.querySelector('h2')).toHaveTextContent('Project goals'));
  expect(body).not.toHaveTextContent('/heading');
});


describe.each([false, true])('phase 3 navigation with dark theme = %s', dark => {
  it('persists full-width mode across editor remounts', async () => {
    const view = render(<ExampleDocument dark={dark} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page options' }));
    const offItem = await screen.findByRole('menuitemcheckbox', { name: 'Full width' });
    expect(offItem).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(offItem);
    expect(document.querySelector('.docs-page-content')).toHaveClass('is-full-width');
    view.unmount();
    render(<ExampleDocument dark={dark} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page options' }));
    const onItem = await screen.findByRole('menuitemcheckbox', { name: 'Full width' });
    expect(onItem).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(onItem);
    expect(document.querySelector('.docs-page-content')).not.toHaveClass('is-full-width');
  });

  it('navigates to stable heading IDs after editing, including nested headings', async () => {
    render(<ExampleDocument dark={dark} initialContent={{ version: 2, sections: [
      { id: 'first', type: 'paragraph', content: [{ type: 'text', text: 'Introduction' }] },
      { id: 'callout', type: 'callout', content: [], children: [
        { id: 'heading', type: 'heading', level: 2, content: [{ type: 'text', text: 'Milestones' }] },
      ] },
    ] }} />);
    const body = screen.getByLabelText('Page content');
    const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
    act(() => { editor.chain().setTextSelection(1).insertContent('New ').run(); });
    fireEvent.click(screen.getByRole('button', { name: 'Page options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'On this page' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Milestones' }));
    await waitFor(() => expect(body).toHaveFocus());
    expect(editor.state.selection.$from.parent.attrs.id).toBe('heading');
    expect(editor.state.selection.$from.parent.type.name).toBe('heading');
  });

  it('dismisses the outline when clicking outside', async () => {
    render(<ExampleDocument dark={dark} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'On this page' }));
    expect(await screen.findByRole('navigation', { name: 'Document outline' })).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByLabelText('Page content'));
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: 'Document outline' })).not.toBeInTheDocument()
    );
  });

  it('closes the outline on a click in another popover, but not in its own', async () => {
    render(<ExampleDocument dark={dark} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'On this page' }));
    const outline = await screen.findByRole('navigation', { name: 'Document outline' });
    fireEvent.pointerDown(outline);
    expect(outline).toBeInTheDocument();

    const otherPopover = document.body.appendChild(document.createElement('div'));
    otherPopover.className = 'ant-popover';
    fireEvent.pointerDown(otherPopover);
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: 'Document outline' })).not.toBeInTheDocument()
    );
    otherPopover.remove();
  });

  it('shows an outline empty state and applies strikethrough from the toolbar', async () => {
    render(<ExampleDocument dark={dark} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'On this page' }));
    expect(await screen.findByText('Add headings to navigate this page.')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('navigation', { name: 'Document outline' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('Add headings to navigate this page.')).not.toBeInTheDocument());
    const body = screen.getByLabelText('Page content');
    const editor = (body as HTMLElement & { editor: TiptapEditor }).editor;
    act(() => { editor.chain().focus().setTextSelection({ from: 1, to: 8 }).run(); });
    const toolbar = within(document.querySelector<HTMLElement>('.docs-toolbar')!);
    await waitFor(() => expect(toolbar.getByRole('button', { name: 'Strikethrough' })).toBeEnabled());
    fireEvent.click(toolbar.getByRole('button', { name: 'Strikethrough' }));
    expect(body.querySelector('s')).toHaveTextContent('Project');
  });
});

describe.each([false, true])('hyperlinks with dark theme = %s', dark => {
  const selectText = () => {
    const body = screen.getByLabelText('Page content');
    const editor = editorForBody();
    act(() => { body.focus(); editor.commands.setTextSelection({ from: 1, to: 14 }); });
    return { body, editor };
  };

  it('adds a link with the keyboard, validates addresses, and edits or removes it inline', async () => {
    render(<ExampleDocument dark={dark} />);
    const { body } = selectText();
    fireEvent.keyDown(body, { key: 'k', ctrlKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'Link' });
    fireEvent.change(within(dialog).getByLabelText('Link URL'), { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter a valid web address');
    expect(body.querySelector('a')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Link URL'), { target: { value: 'example.com/brief' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(body.querySelector('a')).toHaveAttribute('href', 'https://example.com/brief'));
    expect(body.querySelector('a')).toHaveTextContent('Project goals');
    expect(onContentChange.mock.lastCall?.[0].sections[0].content[0].marks).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'link', attrs: expect.objectContaining({ href: 'https://example.com/brief' }) })]));
    fireEvent.click(body.querySelector('a')!);
    const preview = await screen.findByRole('dialog', { name: 'Link' });
    expect(within(preview).getByRole('link')).toHaveAttribute('target', '_blank');
    fireEvent.click(within(preview).getByRole('button', { name: 'Edit link' }));
    fireEvent.change(within(preview).getByLabelText('Link URL'), { target: { value: 'https://example.org/updated' } });
    fireEvent.click(within(preview).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(body.querySelector('a')).toHaveAttribute('href', 'https://example.org/updated'));
    fireEvent.click(body.querySelector('a')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove link' }));
    await waitFor(() => expect(body.querySelector('a')).toBeNull());
    expect(body).toHaveTextContent('Project goals');
  });

  it('links selected text when pasting a URL and supports copying and modifier-click opening', async () => {
    render(<ExampleDocument dark={dark} />);
    const { body } = selectText();
    fireEvent.paste(body, { clipboardData: { getData: () => 'https://example.com/brief' } });
    const anchor = body.querySelector('a')!;
    expect(anchor).toHaveTextContent('Project goals');
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    fireEvent.click(anchor, { metaKey: true });
    expect(open).toHaveBeenCalledWith('https://example.com/brief', '_blank', 'noopener,noreferrer');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    fireEvent.click(anchor);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://example.com/brief'));
    expect(await within(screen.getByRole('dialog', { name: 'Link' })).findByRole('status')).toHaveTextContent('Link copied');
  });

  it('inserts display text at the cursor and restores focus when cancelling', async () => {
    render(<ExampleDocument dark={dark} initialContent={emptyPage} />);
    const body = screen.getByLabelText('Page content');
    act(() => { body.focus(); editorForBody().commands.setTextSelection(1); });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link' });
    fireEvent.change(within(dialog).getByLabelText('Text to display'), { target: { value: 'Read the brief' } });
    fireEvent.change(within(dialog).getByLabelText('Link URL'), { target: { value: 'https://example.com' } });
    fireEvent.submit(within(dialog).getByRole('button', { name: 'Apply' }).closest('form')!);
    await waitFor(() => expect(body.querySelector('a')).toHaveTextContent('Read the brief'));
    fireEvent.keyDown(body, { key: 'k', metaKey: true });
    await screen.findByRole('dialog', { name: 'Link' });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Link' })).not.toBeInTheDocument());
    await waitFor(() => expect(body).toHaveFocus());
  });
});


it('previews a loaded link on hover without changing the selection and reports copy failures', async () => {
  render(<ExampleDocument dark={false} initialContent={{ version: 1, sections: [
    { id: crypto.randomUUID(), type: 'paragraph', content: [{ type: 'text', text: 'Project brief', marks: [{ type: 'link', attrs: { href: 'https://example.com/brief' } }] }] },
  ] }} />);
  const body = screen.getByLabelText('Page content');
  const selection = editorForBody().state.selection;
  fireEvent.mouseOver(body.querySelector('a')!);
  const preview = await screen.findByRole('dialog', { name: 'Link' });
  expect(editorForBody().state.selection.eq(selection)).toBe(true);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('Not allowed')) } });
  fireEvent.click(within(preview).getByRole('button', { name: 'Copy link' }));
  expect(await within(preview).findByRole('status')).toHaveTextContent('Could not copy');
  fireEvent.pointerDown(body);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Link' })).not.toBeInTheDocument());
});

it('adds a link from the selection toolbar and preserves bold text', async () => {
  render(<ExampleDocument dark={true} />);
  const body = screen.getByLabelText('Page content');
  const editor = editorForBody();
  act(() => { body.focus(); editor.chain().setTextSelection({ from: 1, to: 14 }).toggleBold().run(); });
  const bubbleToolbar = document.querySelector('.docs-bubble-toolbar')!;
  fireEvent.click(within(bubbleToolbar as HTMLElement).getByRole('button', { name: 'Link' }));
  const dialog = await screen.findByRole('dialog', { name: 'Link' });
  fireEvent.change(within(dialog).getByLabelText('Text to display'), { target: { value: 'Read brief' } });
  fireEvent.change(within(dialog).getByLabelText('Link URL'), { target: { value: 'example.com/brief' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(body.querySelector('a')).toHaveTextContent('Read brief'));
  expect(body.querySelector('strong')).toHaveTextContent('Read brief');
});
