import { Avatar, Button, Select, Tag, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import type { IApproverMember, IApproverPerson } from '@/types/timesheets/timesheets.types';

export const personName = (person: IApproverPerson): string => person.name ?? '—';

interface ApproverChipsProps {
  member: IApproverMember;
  /** The most optional approvers one member may have. */
  max: number;
  /** Everyone any listed member can still be given; `member.candidateIds` picks from it. */
  people: IApproverPerson[];
  busy: boolean;
  onAdd: (approver: IApproverPerson) => void;
  onRemove: (approver: IApproverPerson) => void;
}

const Person = ({ person }: { person: IApproverPerson }) => (
  <>
    <Avatar size={18} src={person.avatarUrl} alt="">
      {personName(person).charAt(0)}
    </Avatar>
    {personName(person)}
  </>
);

/** One member's approvers: the fixed ones, the optional ones with a remove button, and the add list. */
export const ApproverChips = ({
  member,
  max,
  people,
  busy,
  onAdd,
  onRemove,
}: ApproverChipsProps) => {
  const { t } = useTranslation('timesheets');
  const name = personName(member.user);
  const candidates = people.filter(person => member.candidateIds.includes(person.id));
  const fixed = [
    ...member.mandatory.map(person => ({
      person,
      role: t('approvers.teamLead', { defaultValue: 'Team Lead' }),
    })),
    ...member.fallback.map(person => ({
      person,
      role: t('approvers.fallback', { defaultValue: 'Fallback' }),
    })),
  ];

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ul
        className="m-0 flex list-none flex-wrap gap-2 p-0"
        aria-label={t('approvers.listFor', { name, defaultValue: 'Approvers for {{name}}' })}
      >
        {fixed.map(({ person, role }) => (
          <li key={person.id}>
            <Tag className="m-0 inline-flex items-center gap-1 py-1">
              <Person person={person} />
              <Typography.Text type="secondary">{role}</Typography.Text>
            </Tag>
          </li>
        ))}
        {member.optional.map(person => (
          <li key={person.id}>
            <Tag className="m-0 inline-flex items-center gap-1 py-1">
              <Person person={person} />
              <Typography.Text type="secondary">
                {t('approvers.optional', { defaultValue: 'Optional' })}
              </Typography.Text>
              <Button
                type="text"
                size="small"
                disabled={busy}
                aria-label={t('approvers.remove', {
                  name: personName(person),
                  member: name,
                  defaultValue: 'Remove {{name}} as an approver for {{member}}',
                })}
                onClick={() => onRemove(person)}
              >
                ×
              </Button>
            </Tag>
          </li>
        ))}
      </ul>
      {member.optional.length >= max ? (
        <Typography.Text type={member.optional.length > max ? 'warning' : 'secondary'}>
          {member.optional.length > max
            ? t('approvers.overLimit', {
                total: member.optional.length,
                max,
                defaultValue: '{{total}} of {{max}}, over the new limit',
              })
            : t('approvers.maxReached', { max, defaultValue: 'Max {{max}} optional' })}
        </Typography.Text>
      ) : (
        <Select<string>
          className="w-48"
          showSearch
          optionFilterProp="label"
          disabled={busy}
          value={null as unknown as string}
          placeholder={t('approvers.add', { defaultValue: '+ Add approver' })}
          aria-label={t('approvers.addFor', { name, defaultValue: 'Add approver for {{name}}' })}
          options={candidates.map(person => ({ value: person.id, label: personName(person) }))}
          onChange={id => {
            const person = candidates.find(candidate => candidate.id === id);
            if (person) onAdd(person);
          }}
        />
      )}
    </div>
  );
};
