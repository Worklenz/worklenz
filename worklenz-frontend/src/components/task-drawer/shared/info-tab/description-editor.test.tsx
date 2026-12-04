import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import DescriptionEditor from './description-editor';
import { projectCommentsApiService } from '@/api/projects/comments/project-comments.api.service';

const quillMock = vi.hoisted(() => ({
  formatText: vi.fn(),
  format: vi.fn(),
  register: vi.fn(),
}));

const socketMock = vi.hoisted(() => ({
  emit: vi.fn(),
  connected: false,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue || key,
  }),
}));

vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({
      themeReducer: { mode: 'light' },
    }),
}));

vi.mock('@/socket/socketContext', () => ({
  useSocket: () => ({
    socket: socketMock,
    connected: socketMock.connected,
  }),
}));

vi.mock('@/utils/errorLogger', () => ({
  default: {
    error: vi.fn(),
  },
}));

vi.mock('@/api/projects/comments/project-comments.api.service', () => ({
  projectCommentsApiService: {
    getMentionMembers: vi.fn(),
  },
}));

vi.mock('react-quill-new', async () => {
  const React = await import('react');

  interface MockEditor {
    root: HTMLDivElement;
    getText: () => string;
    getSelection: () => { index: number; length: number };
    getBounds: () => { left: number; top: number; bottom: number };
    getFormat: () => Record<string, unknown>;
    format: (...args: unknown[]) => void;
    formatText: (...args: unknown[]) => void;
    deleteText: (index: number, length: number) => void;
    insertText: (index: number, text: string) => void;
    setSelection: (index: number) => void;
    focus: () => void;
  }

  interface MockProps {
    value?: string;
    defaultValue?: string;
    onChange: (value: string) => void;
    onChangeSelection?: () => void;
    onKeyDown?: React.KeyboardEventHandler<HTMLTextAreaElement>;
  }

  const MockQuill = React.forwardRef<{ getEditor: () => MockEditor }, MockProps>(
    ({ value, defaultValue, onChange, onChangeSelection, onKeyDown }, ref) => {
      const initialValue = value ?? defaultValue ?? '';
      const [editorValue, setEditorValue] = React.useState(initialValue);
      const valueRef = React.useRef(initialValue);
      const cursorRef = React.useRef(initialValue.length);
      const editorRoot = React.useMemo(() => document.createElement('div'), []);
      const onChangeRef = React.useRef(onChange);
      valueRef.current = editorValue;
      editorRoot.innerHTML = editorValue;
      onChangeRef.current = onChange;

      const commit = (nextValue: string, cursor: number) => {
        valueRef.current = nextValue;
        cursorRef.current = cursor;
        editorRoot.innerHTML = nextValue;
        setEditorValue(nextValue);
        onChangeRef.current(nextValue);
      };

      const editor = React.useMemo<MockEditor>(
        () => ({
          root: editorRoot,
          getText: () => valueRef.current,
          getSelection: () => ({ index: cursorRef.current, length: 0 }),
          getBounds: () => ({ left: 0, top: 0, bottom: 20 }),
          getFormat: () => ({}),
          format: (...args) => quillMock.format(...args),
          formatText: (...args) => quillMock.formatText(...args),
          deleteText: (index, length) =>
            commit(
              valueRef.current.slice(0, index) + valueRef.current.slice(index + length),
              index
            ),
          insertText: (index, text) =>
            commit(
              valueRef.current.slice(0, index) + text + valueRef.current.slice(index),
              index + text.length
            ),
          setSelection: index => {
            cursorRef.current = index;
          },
          focus: () => undefined,
        }),
        []
      );

      React.useImperativeHandle(ref, () => ({ getEditor: () => editor }), [editor]);

      return (
        <div data-testid="mock-quill-editor">
          <textarea
            data-testid="mock-quill-textarea"
            value={editorValue}
            onChange={event => {
              const nextValue = event.target.value;
              commit(nextValue, nextValue.length);
            }}
            onSelect={onChangeSelection}
            onKeyDown={onKeyDown}
          />
        </div>
      );
    }
  );
  MockQuill.displayName = 'MockQuill';

  class InlineBlot {}

  return {
    default: MockQuill,
    Quill: {
      import: () => InlineBlot,
      register: quillMock.register,
    },
  };
});

describe('DescriptionEditor', () => {
  beforeEach(() => {
    vi.mocked(projectCommentsApiService.getMentionMembers).mockReset();
    quillMock.formatText.mockClear();
    quillMock.format.mockClear();
    quillMock.register.mockClear();
    socketMock.emit.mockReset();
    socketMock.connected = false;
  });

  it('renders heading and normal text formatting in preview mode', () => {
    const formattedHtml = '<h2>Heading 2 Title</h2><h3>Heading 3 Subtitle</h3><p>Normal text description</p>';

    const { container } = render(
      <DescriptionEditor
        description={formattedHtml}
        taskId="task-123"
        parentTaskId={null}
      />
    );

    const heading2 = container.querySelector('h2');
    const heading3 = container.querySelector('h3');
    const paragraph = container.querySelector('p');

    expect(heading2).toBeInTheDocument();
    expect(heading2?.textContent).toBe('Heading 2 Title');

    expect(heading3).toBeInTheDocument();
    expect(heading3?.textContent).toBe('Heading 3 Subtitle');

    expect(paragraph).toBeInTheDocument();
    expect(paragraph?.textContent).toBe('Normal text description');
  });

  it('renders placeholder when description is empty or <p><br></p>', () => {
    render(
      <DescriptionEditor
        description="<p><br></p>"
        taskId="task-123"
        parentTaskId={null}
      />
    );

    expect(screen.getByText('Click to add description')).toBeInTheDocument();
  });

  it('switches to editor mode when clicked', async () => {
    render(
      <DescriptionEditor
        description="<h2>My Heading</h2>"
        taskId="task-123"
        parentTaskId={null}
      />
    );

    const preview = screen.getByText('My Heading');
    fireEvent.click(preview);

    expect(await screen.findByTestId('mock-quill-editor')).toBeInTheDocument();
    expect(screen.getByText('Save')).toBeInTheDocument();
    expect(screen.getByText('Discard')).toBeInTheDocument();
  });

  it('shows project members for @ queries and inserts the selected mention', async () => {
    vi.mocked(projectCommentsApiService.getMentionMembers).mockResolvedValue({
      done: true,
      body: [{ id: 'member-1', name: 'Alice Example', role: <span /> }],
    });

    render(
      <DescriptionEditor
        description={null}
        taskId="task-123"
        parentTaskId={null}
        projectId="project-123"
      />
    );

    fireEvent.click(screen.getByText('Click to add description'));
    const textarea = await screen.findByTestId('mock-quill-textarea');
    await waitFor(() =>
      expect(projectCommentsApiService.getMentionMembers).toHaveBeenCalledWith(
        'project-123',
        1,
        200,
        null,
        null,
        ''
      )
    );
    fireEvent.change(textarea, { target: { value: '@Ali' } });

    const suggestion = await screen.findByRole('option', { name: 'Alice Example' });
    expect(screen.getByTestId('description-mention-suggestions')).toBeInTheDocument();
    fireEvent.mouseDown(suggestion);

    expect(textarea).toHaveValue('@Alice Example ');
    expect(quillMock.format).toHaveBeenCalledWith('mention', false, 'user');
    await waitFor(() =>
      expect(quillMock.formatText).toHaveBeenCalledWith(0, 14, 'mention', true, 'silent')
    );
  });

  it('keeps the editor active after selecting an attached suggestion', async () => {
    socketMock.connected = true;
    socketMock.emit.mockImplementation(
      (
        _event: string,
        _payload: string,
        acknowledge?: (response: { success: boolean }) => void
      ) =>
        acknowledge?.({ success: true })
    );
    vi.mocked(projectCommentsApiService.getMentionMembers).mockResolvedValue({
      done: true,
      body: [{ id: 'member-1', name: 'Alice Example', role: <span /> }],
    });

    render(
      <DescriptionEditor
        description={null}
        taskId="task-123"
        parentTaskId={null}
        projectId="project-123"
      />
    );

    fireEvent.click(screen.getByText('Click to add description'));
    const textarea = await screen.findByTestId('mock-quill-textarea');
    await waitFor(() => expect(projectCommentsApiService.getMentionMembers).toHaveBeenCalled());
    fireEvent.change(textarea, { target: { value: '@Ali' } });

    fireEvent.mouseDown(await screen.findByRole('option', { name: 'Alice Example' }));

    expect(screen.getByTestId('mock-quill-editor')).toBeInTheDocument();
    expect(socketMock.emit).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: '@Alice Example  next' } });

    expect(textarea).toHaveValue('@Alice Example  next');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(socketMock.emit).not.toHaveBeenCalled();
  });

  it('does not save or close when the suggestion detaches during mousedown', async () => {
    socketMock.connected = true;
    socketMock.emit.mockImplementation(
      (
        _event: string,
        _payload: string,
        acknowledge?: (response: { success: boolean }) => void
      ) =>
        acknowledge?.({ success: true })
    );
    vi.mocked(projectCommentsApiService.getMentionMembers).mockResolvedValue({
      done: true,
      body: [{ id: 'member-1', name: 'Alice Example', role: <span /> }],
    });

    render(
      <DescriptionEditor
        description={null}
        taskId="task-123"
        parentTaskId={null}
        projectId="project-123"
      />
    );

    fireEvent.click(screen.getByText('Click to add description'));
    const textarea = await screen.findByTestId('mock-quill-textarea');
    await waitFor(() => expect(projectCommentsApiService.getMentionMembers).toHaveBeenCalled());
    fireEvent.change(textarea, { target: { value: '@Ali' } });

    const suggestion = await screen.findByRole('option', { name: 'Alice Example' });
    suggestion.addEventListener('mousedown', () => suggestion.remove(), {
      capture: true,
      once: true,
    });
    fireEvent.mouseDown(suggestion);

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(suggestion).not.toBeInTheDocument();
    expect(socketMock.emit).not.toHaveBeenCalled();
    expect(screen.getByTestId('mock-quill-editor')).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: '@Alice Example  next' } });

    expect(textarea).toHaveValue('@Alice Example  next');
    expect(socketMock.emit).not.toHaveBeenCalled();
  });

  it('highlights a matching member mention while the description is still being edited', async () => {
    vi.mocked(projectCommentsApiService.getMentionMembers).mockResolvedValue({
      done: true,
      body: [{ id: 'member-1', name: 'Alice Example', role: <span /> }],
    });

    render(
      <DescriptionEditor
        description={null}
        taskId="task-123"
        parentTaskId={null}
        projectId="project-123"
      />
    );

    fireEvent.click(screen.getByText('Click to add description'));
    const textarea = await screen.findByTestId('mock-quill-textarea');
    await waitFor(() => expect(projectCommentsApiService.getMentionMembers).toHaveBeenCalled());
    fireEvent.change(textarea, { target: { value: '@Alice Example' } });

    await waitFor(() =>
      expect(quillMock.formatText).toHaveBeenCalledWith(0, 14, 'mention', true, 'silent')
    );
  });

  it('preserves mention marks while members load and clears stale marks after lookup succeeds', async () => {
    let resolveMembers!: (
      response: Awaited<ReturnType<typeof projectCommentsApiService.getMentionMembers>>
    ) => void;
    vi.mocked(projectCommentsApiService.getMentionMembers).mockReturnValue(
      new Promise(resolve => {
        resolveMembers = resolve;
      })
    );

    render(
      <DescriptionEditor
        description='<p><span class="mentions">@Former Member</span></p>'
        taskId="task-123"
        parentTaskId={null}
        projectId="project-123"
      />
    );

    fireEvent.click(screen.getByText('@Former Member'));
    const textarea = await screen.findByTestId('mock-quill-textarea');
    await waitFor(() => expect(projectCommentsApiService.getMentionMembers).toHaveBeenCalled());

    fireEvent.select(textarea);
    expect(quillMock.formatText).not.toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number),
      'mention',
      false,
      'silent'
    );

    resolveMembers({
      done: true,
      body: [{ id: 'member-1', name: 'Alice Example', role: <span /> }],
    });

    await waitFor(() =>
      expect(quillMock.formatText).toHaveBeenCalledWith(
        expect.any(Number),
        expect.any(Number),
        'mention',
        false,
        'silent'
      )
    );
  });

  it('closes mention suggestions on Escape without discarding the draft', async () => {
    vi.mocked(projectCommentsApiService.getMentionMembers).mockResolvedValue({
      done: true,
      body: [{ id: 'member-1', name: 'Alice Example', role: <span /> }],
    });

    render(
      <DescriptionEditor
        description={null}
        taskId="task-123"
        parentTaskId={null}
        projectId="project-123"
      />
    );

    fireEvent.click(screen.getByText('Click to add description'));
    const textarea = await screen.findByTestId('mock-quill-textarea');
    await waitFor(() => expect(projectCommentsApiService.getMentionMembers).toHaveBeenCalled());
    fireEvent.change(textarea, { target: { value: 'Draft @Ali' } });
    expect(await screen.findByRole('option', { name: 'Alice Example' })).toBeInTheDocument();

    fireEvent.keyDown(textarea, { key: 'Escape' });

    expect(screen.queryByTestId('description-mention-suggestions')).not.toBeInTheDocument();
    expect(screen.getByTestId('mock-quill-editor')).toBeInTheDocument();
    expect(textarea).toHaveValue('Draft @Ali');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('does not insert a mention when Enter confirms active IME composition', async () => {
    vi.mocked(projectCommentsApiService.getMentionMembers).mockResolvedValue({
      done: true,
      body: [{ id: 'member-1', name: 'Alice Example', role: <span /> }],
    });

    render(
      <DescriptionEditor
        description={null}
        taskId="task-123"
        parentTaskId={null}
        projectId="project-123"
      />
    );

    fireEvent.click(screen.getByText('Click to add description'));
    const textarea = await screen.findByTestId('mock-quill-textarea');
    await waitFor(() => expect(projectCommentsApiService.getMentionMembers).toHaveBeenCalled());
    fireEvent.change(textarea, { target: { value: '@Ali' } });
    expect(await screen.findByRole('option', { name: 'Alice Example' })).toBeInTheDocument();

    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true });

    expect(textarea).toHaveValue('@Ali');
    expect(screen.getByTestId('description-mention-suggestions')).toBeInTheDocument();
  });

  it('hides an unmatched suggestion query containing whitespace', async () => {
    vi.mocked(projectCommentsApiService.getMentionMembers).mockResolvedValue({
      done: true,
      body: [{ id: 'member-1', name: 'Alice Example', role: <span /> }],
    });

    render(
      <DescriptionEditor
        description={null}
        taskId="task-123"
        parentTaskId={null}
        projectId="project-123"
      />
    );

    fireEvent.click(screen.getByText('Click to add description'));
    const textarea = await screen.findByTestId('mock-quill-textarea');
    await waitFor(() => expect(projectCommentsApiService.getMentionMembers).toHaveBeenCalled());
    fireEvent.change(textarea, { target: { value: '@Unknown Member' } });

    await waitFor(() =>
      expect(screen.queryByTestId('description-mention-suggestions')).not.toBeInTheDocument()
    );
  });

  it('keeps typed spaces in the draft while the editor is open', async () => {
    render(
      <DescriptionEditor
        description={null}
        taskId="task-123"
        parentTaskId={null}
      />
    );

    fireEvent.click(screen.getByText('Click to add description'));
    const textarea = await screen.findByTestId('mock-quill-textarea');

    fireEvent.change(textarea, { target: { value: 'hello world test' } });

    expect(textarea).toHaveValue('hello world test');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });
});
