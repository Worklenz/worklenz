import { Card, Flex, Typography } from '@/shared/antd-imports';
import React from 'react';

interface InsightCardProps {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  loading?: boolean;
}

const OverviewStatCard = React.memo(
  ({ icon, title, children, loading = false }: InsightCardProps) => {
    return (
      <div className="overview-stat-card" style={{ width: '100%' }}>
        <Card
          styles={{ body: { padding: 16 } }}
          loading={loading}
        >
          <Flex gap={12} align="flex-start">
            <div className="overview-stat-card-icon">{icon}</div>

            <Flex vertical gap={2} style={{ flex: 1, minWidth: 0 }}>
              <Typography.Text style={{ fontSize: 14, fontWeight: 600 }}>{title}</Typography.Text>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                {children}
              </div>
            </Flex>
          </Flex>
        </Card>
      </div>
    );
  }
);

OverviewStatCard.displayName = 'OverviewStatCard';

export default OverviewStatCard;
