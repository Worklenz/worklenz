import { Editor } from '@tiptap/core';
import {
  BoldOutlined,
  CheckSquareOutlined,
  ClearOutlined,
  CodeOutlined,
  ItalicOutlined,
  OrderedListOutlined,
  StrikethroughOutlined,
  UnderlineOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  clearDocumentFormatting,
  toggleDocumentHeading,
  toggleDocumentList,
  toggleDocumentQuote,
} from './docs-block-commands';
import { ToolbarButton, ToolbarDivider } from './docs-toolbar-button';

interface DocsFormatButtonsProps {
  editor: Editor | null;
  /** Each toolbar opens links its own way. */
  linkControl: ReactNode;
}

/** The formatting controls shared by the page toolbar and the selection toolbar. */
export const DocsFormatButtons = ({ editor, linkControl }: DocsFormatButtonsProps) => {
  const { t } = useTranslation('project-view-docs');

  const button = (
    key: string,
    label: string,
    icon: ReactNode,
    active: boolean,
    run: (current: Editor) => void
  ) => (
    <ToolbarButton
      key={key}
      label={label}
      active={active}
      disabled={!editor}
      onClick={() => editor && run(editor)}
    >
      {icon}
    </ToolbarButton>
  );
  const mark = (name: string, label: string, icon: ReactNode) =>
    button(name, label, icon, !!editor?.isActive(name), current =>
      current.chain().focus().toggleMark(name).run()
    );

  return (
    <>
      {([1, 2, 3] as const).map(level =>
        button(
          `heading${level}`,
          t(`heading${level}`, { defaultValue: `Heading ${level}` }),
          `H${level}`,
          !!editor?.isActive('heading', { level }),
          current => toggleDocumentHeading(current, level)
        )
      )}
      <ToolbarDivider />
      {mark('bold', t('bold', { defaultValue: 'Bold' }), <BoldOutlined />)}
      {mark('italic', t('italic', { defaultValue: 'Italic' }), <ItalicOutlined />)}
      {mark('underline', t('underline', { defaultValue: 'Underline' }), <UnderlineOutlined />)}
      {mark('strike', t('strike', { defaultValue: 'Strikethrough' }), <StrikethroughOutlined />)}
      {mark('code', t('inlineCode', { defaultValue: 'Inline code' }), <CodeOutlined />)}
      {linkControl}
      <ToolbarDivider />
      {button(
        'bulletList',
        t('bulletList', { defaultValue: 'Bullet list' }),
        <UnorderedListOutlined />,
        !!editor?.isActive('bulletList'),
        current => toggleDocumentList(current, 'bulletList')
      )}
      {button(
        'numberedList',
        t('numberedList', { defaultValue: 'Numbered list' }),
        <OrderedListOutlined />,
        !!editor?.isActive('orderedList'),
        current => toggleDocumentList(current, 'numberedList')
      )}
      {button(
        'checklist',
        t('taskList', { defaultValue: 'To-do list' }),
        <CheckSquareOutlined />,
        !!editor?.isActive('taskList'),
        current => toggleDocumentList(current, 'checklist')
      )}
      {button(
        'quote',
        t('quote', { defaultValue: 'Quote' }),
        <span aria-hidden="true">❝</span>,
        !!editor?.isActive('blockquote'),
        toggleDocumentQuote
      )}
      <ToolbarDivider />
      {button(
        'clear',
        t('clearFormatting', { defaultValue: 'Clear formatting' }),
        <ClearOutlined />,
        false,
        current => clearDocumentFormatting(current)
      )}
    </>
  );
};
