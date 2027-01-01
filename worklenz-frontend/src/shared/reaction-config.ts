import { ReactionType } from '@/types/tasks/task-comments.types';

export interface IReactionConfig {
  type: ReactionType;
  emoji: string;
  label: string;
  color: string;
}

export const REACTION_CONFIGS: IReactionConfig[] = [
  {
    type: 'like',
    emoji: '👍',
    label: 'Like',
    color: '#1f65e0',
  },
  {
    type: 'love',
    emoji: '❤️',
    label: 'Love',
    color: '#e5484d',
  },
  {
    type: 'celebrate',
    emoji: '🎉',
    label: 'Celebrate',
    color: '#e09a17',
  },
  {
    type: 'support',
    emoji: '💪',
    label: 'Support',
    color: '#2b9a66',
  },
  {
    type: 'insightful',
    emoji: '💡',
    label: 'Insightful',
    color: '#fadb14',
  },
  {
    type: 'curious',
    emoji: '🤔',
    label: 'Curious',
    color: '#7a4fd6',
  },
];

export const getReactionConfig = (type: ReactionType): IReactionConfig | undefined => {
  return REACTION_CONFIGS.find(config => config.type === type);
};
