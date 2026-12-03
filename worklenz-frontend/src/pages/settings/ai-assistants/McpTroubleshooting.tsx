import React from 'react';
import { useTranslation } from 'react-i18next';
import { Collapse, Typography } from '@/shared/antd-imports';

const TOPICS = [
  {
    key: 'cannotReach',
    question: "The assistant can't reach Worklenz",
    answer:
      'Copy the URL again and check that it is complete. Claude and ChatGPT need a public HTTPS address.',
  },
  {
    key: 'wrongWorkspace',
    question: 'It connected to the wrong workspace',
    answer:
      'A connection uses the workspace that is active when you approve it. Switch workspace in Worklenz, then connect again.',
  },
  {
    key: 'switchedWorkspace',
    question: 'It stopped working after I switched workspace',
    answer:
      'A connection only works while its workspace is the active one. Switch back to it, or connect again.',
  },
  {
    key: 'readOnly',
    question: "It can't create or change anything",
    answer:
      'It was probably connected as Read only. Disconnect it in your assistant, connect again and choose Read and write.',
  },
  {
    key: 'signInAgain',
    question: 'It asks me to sign in again',
    answer:
      'Connect it again with the same steps. If an old entry stays in your connections list, you can revoke it.',
  },
];

interface McpTroubleshootingProps {
  onOpenTopic: (topic: string) => void;
}

const McpTroubleshooting: React.FC<McpTroubleshootingProps> = ({ onOpenTopic }) => {
  const { t } = useTranslation('settings/ai-assistants');

  return (
    <Collapse
      ghost
      size="small"
      items={[
        {
          key: 'troubleshooting',
          label: t('troubleshooting.title', { defaultValue: 'Having trouble?' }),
          children: (
            <Collapse
              size="small"
              accordion
              onChange={keys => {
                const topic = ([] as string[]).concat(keys)[0];
                if (topic) onOpenTopic(topic);
              }}
              items={TOPICS.map(topic => ({
                key: topic.key,
                label: t(`troubleshooting.topics.${topic.key}.question`, {
                  defaultValue: topic.question,
                }),
                children: (
                  <Typography.Text>
                    {t(`troubleshooting.topics.${topic.key}.answer`, {
                      defaultValue: topic.answer,
                    })}
                  </Typography.Text>
                ),
              }))}
            />
          ),
        },
      ]}
    />
  );
};

export default McpTroubleshooting;
