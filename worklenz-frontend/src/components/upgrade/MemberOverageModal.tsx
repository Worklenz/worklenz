import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Flex, Modal, Typography, message, theme } from '@/shared/antd-imports';
import {
  billingApiService,
  type IMemberOverageResponse,
} from '@/api/admin-center/billing.api.service';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { useUpgradeForCurrentUser } from '@/hooks/useUpgradeForCurrentUser';
import { MixpanelBillingEvents } from '@/types/mixpanel-events.types';
import { MemberOverageRow } from './MemberOverageRow';

interface MemberOverageModalProps {
  open: boolean;
  overage: IMemberOverageResponse;
  onClose: () => void;
  onSaved?: (retainedEmails: string[]) => void;
}

export const MemberOverageModal: React.FC<MemberOverageModalProps> = ({
  open,
  overage,
  onClose,
  onSaved,
}) => {
  const { t } = useTranslation('common');
  const { token } = theme.useToken();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const { openUpgradeForCurrentUser } = useUpgradeForCurrentUser();
  const hasTrackedViewRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);

  const nonAdminMembers = useMemo(
    () => overage.members.filter(m => !m.is_owner && !m.is_admin),
    [overage.members]
  );

  const selectableSeats = Math.max(0, (overage.seatLimit ?? 0) - (overage.members.length - nonAdminMembers.length));
  const savedSelection = useMemo(() => {
    const available = new Set(nonAdminMembers.map(member => member.email));
    return (overage.retainedEmails ?? []).filter(email => available.has(email)).slice(0, selectableSeats);
  }, [overage.retainedEmails, nonAdminMembers, selectableSeats]);
  const [selectedEmails, setSelectedEmails] = useState(savedSelection);

  const hasEditedRef = useRef(false);

  // The overage is refreshed while the modal is open, which must not discard the admin's choices.
  useEffect(() => {
    if (!open) {
      hasEditedRef.current = false;
      return;
    }
    if (!hasEditedRef.current) {
      setSelectedEmails(savedSelection);
      return;
    }
    // Too many picks for a smaller allowance are left for the admin to resolve: trimming them
    // here would decide who keeps access by the order they were clicked.
    const available = new Set(nonAdminMembers.map(member => member.email));
    setSelectedEmails(prev => prev.filter(email => available.has(email)));
  }, [open, savedSelection, nonAdminMembers]);

  useEffect(() => {
    if (open && !hasTrackedViewRef.current) {
      hasTrackedViewRef.current = true;
      trackMixpanelEvent(MixpanelBillingEvents.MEMBER_OVERAGE_SCREEN_VIEWED, {
        seats: overage.seatLimit,
        count: overage.activeCount,
      });
    }
    if (!open) {
      hasTrackedViewRef.current = false;
    }
  }, [open, overage.activeCount, overage.seatLimit, trackMixpanelEvent]);

  const isLimitReached = selectedEmails.length >= selectableSeats;
  const isOverSelected = selectedEmails.length > selectableSeats;

  const handleToggle = (email: string) => {
    hasEditedRef.current = true;
    setSelectedEmails(prev => {
      if (prev.includes(email)) {
        return prev.filter(item => item !== email);
      }
      if (prev.length >= selectableSeats) {
        return prev;
      }
      return [...prev, email];
    });
  };

  const handleSave = async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const response = await billingApiService.selectRetainedMembers(selectedEmails);
      if (response.done) {
        message.success(
          t('memberOverage.savedSuccess', {
            defaultValue: 'Member access updated successfully',
          })
        );
        onSaved?.(selectedEmails);
        onClose();
      } else {
        message.error(
          response.message ||
            t('memberOverage.savedError', {
              defaultValue: 'Failed to update member access',
            })
        );
      }
    } catch {
      message.error(
        t('memberOverage.savedError', {
          defaultValue: 'Failed to update member access',
        })
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpgrade = () => {
    onClose();
    void openUpgradeForCurrentUser('member_overage');
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      centered
      width={520}
      zIndex={1050}
      title={t('memberOverage.title', { defaultValue: 'Manage team member access' })}
    >
      <Flex vertical gap={16}>
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          {t('memberOverage.summary', {
            defaultValue: 'Your plan covers {{seats}} members, you have {{count}}.',
            seats: overage.seatLimit,
            count: overage.activeCount,
          })}
        </Typography.Paragraph>

        <Flex justify="space-between" align="center">
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {t('memberOverage.selectHint', {
              defaultValue: 'Select up to {{seats}} members to keep full access.',
              seats: selectableSeats,
            })}
          </Typography.Text>
          <Typography.Text
            strong
            style={{ fontSize: 13, color: isOverSelected ? token.colorError : token.colorPrimary }}
          >
            {selectedEmails.length} / {selectableSeats}
          </Typography.Text>
        </Flex>

        <Flex
          vertical
          gap={8}
          style={{
            maxHeight: 280,
            overflowY: 'auto',
            paddingRight: 4,
          }}
        >
          {overage.members.map(member => (
            <MemberOverageRow
              key={member.email}
              member={member}
              isSelected={selectedEmails.includes(member.email)}
              isLimitReached={isLimitReached}
              onToggle={handleToggle}
            />
          ))}
          {nonAdminMembers.length === 0 && (
            <Typography.Text type="secondary">
              {t('memberOverage.noNonAdminMembers', {
                defaultValue: 'No non-admin members to select.',
              })}
            </Typography.Text>
          )}
        </Flex>

        <Flex justify="flex-end" gap={8} wrap>
          <Button onClick={handleSave} loading={isSaving} disabled={isOverSelected}>
            {t('memberOverage.saveSelection', { defaultValue: 'Save selection' })}
          </Button>
          <Button type="primary" onClick={handleUpgrade}>
            {t('memberOverage.upgradeToBusiness', { defaultValue: 'Upgrade to Business' })}
          </Button>
        </Flex>
      </Flex>
    </Modal>
  );
};
