import React, { useEffect, useState } from 'react';
import { Doughnut } from 'react-chartjs-2';
import { Chart, ArcElement } from 'chart.js';
import { Flex, Spin } from '@/shared/antd-imports';
import { ChartOptions } from 'chart.js';
import { projectInsightsApiService } from '@/api/projects/insights/project-insights.api.service';
import { ITaskStatusCounts } from '@/types/project/project-insights.types';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useTranslation } from 'react-i18next';

Chart.register(ArcElement);

const StatusOverview = () => {
  const { includeArchivedTasks, projectId } = useAppSelector(state => state.projectInsightsReducer);
  const { t } = useTranslation('project-view-insights');

  const [stats, setStats] = useState<ITaskStatusCounts[]>([]);
  const [loading, setLoading] = useState(false);
  const { refreshTimestamp } = useAppSelector(state => state.projectReducer);

  const getTaskStatusCounts = async () => {
    if (!projectId) return;

    setLoading(true);
    try {
      const res = await projectInsightsApiService.getTaskStatusCounts(
        projectId,
        includeArchivedTasks
      );
      if (res.done) {
        setStats(res.body);
      }
    } catch (error) {
      console.error('Error fetching task status counts:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    getTaskStatusCounts();
  }, [projectId, includeArchivedTasks, refreshTimestamp]);

  const totalCount = stats.reduce((sum, status) => sum + (Number(status.y) || 0), 0);

  const options: ChartOptions<'doughnut'> = {
    responsive: true,
    maintainAspectRatio: false,
    cutout: '72%',
    animation: { duration: 400 },
    plugins: {
      datalabels: {
        display: false,
      },
      legend: {
        display: false,
      },
      tooltip: {
        callbacks: {
          label: context => {
            const value = context.raw as number;
            return `${context.label}: ${value} ${t('priorityChart.taskCount', { defaultValue: 'task' })}${value !== 1 ? 's' : ''}`;
          },
        },
      },
    },
  };

  const data = {
    labels: stats.map(status => status.name),
    datasets: [
      {
        label: t('priorityChart.tasks', { defaultValue: 'Tasks' }),
        data: stats.map(status => status.y),
        backgroundColor: stats.map(status => status.color),
        hoverBackgroundColor: stats.map(status => status.color + '90'),
        // Real gaps, so no panel color shows up in the PDF export.
        borderWidth: 0,
        spacing: 3,
        borderRadius: 3,
      },
    ],
  };

  if (loading) {
    return (
      <Flex justify="center" align="center" style={{ height: 260 }}>
        <Spin size="large" />
      </Flex>
    );
  }

  return (
    <div className="wl-donut">
      <div className="wl-donut-chart">
        <Doughnut options={options} data={data} />
        <div className="wl-donut-center">
          <strong>{totalCount}</strong>
          <span>{t('priorityChart.tasks', { defaultValue: 'Tasks' })}</span>
        </div>
      </div>

      <ul className="wl-legend">
        {stats.map(status => (
          <li key={status.name}>
            <i style={{ backgroundColor: status.color }} />
            <span>{status.name}</span>
            <b>{status.y}</b>
          </li>
        ))}
      </ul>
    </div>
  );
};

export default StatusOverview;
