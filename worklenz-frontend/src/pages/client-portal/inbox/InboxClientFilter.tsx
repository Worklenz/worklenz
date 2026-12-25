import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Select } from '@/shared/antd-imports';
import { useGetPortalOrganizationsQuery } from '@/api/client-portal/portal-access-api';
import { useGetClientBoardRowQuery } from '@/api/client-portal/portal-board-api';
import { PortalLoader } from '@/components/client-portal/v2/PortalLoader';
import { useDebouncedValue } from '@/components/client-portal/v2/useDebouncedValue';
import { decodeHtmlEntities } from '@/utils/html-entities';

interface InboxClientFilterProps {
  value?: string;
  onChange: (clientId?: string) => void;
}

/** Narrows the inbox to one client. The server does the search, so any number of clients can be found. */
export const InboxClientFilter = ({ value, onChange }: InboxClientFilterProps) => {
  const { t } = useTranslation('client-portal-v2-inbox');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search.trim());

  const organizations = useGetPortalOrganizationsQuery({
    limit: 100,
    search: debouncedSearch || undefined,
  });
  const options = (organizations.data?.body?.items ?? []).map(organization => ({
    value: organization.id,
    label: decodeHtmlEntities(organization.name),
  }));

  // The chosen client may be outside the loaded page; without its name the box would show the id.
  const isSelectedLoaded = options.some(option => option.value === value);
  const selectedQuery = useGetClientBoardRowQuery(value ?? '', {
    skip: !value || organizations.isLoading || isSelectedLoaded,
  });
  const selected = selectedQuery.currentData?.body;
  const selectedOption =
    value && !isSelectedLoaded && !search && selected
      ? [{ value, label: decodeHtmlEntities(selected.name) }]
      : [];
  const isSearching = search.trim() !== debouncedSearch || organizations.isFetching;

  return (
    <Select<string>
      allowClear
      showSearch
      filterOption={false}
      style={{ minWidth: 200 }}
      value={value}
      loading={isSearching}
      notFoundContent={isSearching ? <PortalLoader /> : undefined}
      aria-label={t('filter.client', { defaultValue: 'Client' })}
      placeholder={t('filter.allClients', { defaultValue: 'All clients' })}
      onSearch={setSearch}
      onChange={next => {
        setSearch('');
        onChange(next);
      }}
      options={[...selectedOption, ...options]}
    />
  );
};
