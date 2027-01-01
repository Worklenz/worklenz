import React, { useEffect, useState, useRef, forwardRef, useImperativeHandle } from 'react';
import { Bar } from 'react-chartjs-2';
import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LinearScale,
  Title,
  Tooltip,
  ChartData,
} from 'chart.js';
import ChartDataLabels from 'chartjs-plugin-datalabels';
import { IRPTTimeProject } from '@/types/reporting/reporting.types';
import { useAppSelector } from '@/hooks/useAppSelector';
import logger from '@/utils/errorLogger';
import { getChartAxis } from '@/utils/chart-axis';
import {
  CHART_BAR,
  CHART_COLORS,
  CHART_TOOLTIP,
  getChartLegendLabels,
} from '@/utils/chart-palette';
import { reportingTimesheetApiService } from '@/api/reporting/reporting.timesheet.api.service';

ChartJS.register(CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend, ChartDataLabels);

enum IToggleOptions {
  'WORKING_DAYS',
  'MAN_DAYS',
}

export interface EstimatedVsActualTimeSheetRef {
  exportChart: () => void;
}

interface IEstimatedVsActualTimeSheetProps {
  type: string;
}

const EstimatedVsActualTimeSheet = forwardRef<
  EstimatedVsActualTimeSheetRef,
  IEstimatedVsActualTimeSheetProps
>(({ type }, ref) => {
  const chartRef = useRef<any>(null);

  // State for filters and data
  const [jsonData, setJsonData] = useState<IRPTTimeProject[]>([]);
  const [loading, setLoading] = useState(false);

  const [chartHeight, setChartHeight] = useState(600);
  const [chartWidth, setChartWidth] = useState(1080);

  const themeMode = useAppSelector(state => state.themeReducer.mode);

  const {
    teams,
    loadingTeams,
    categories,
    loadingCategories,
    noCategory,
    projects: filterProjects,
    loadingProjects,
    billable,
    archived,
  } = useAppSelector(state => state.timeReportsOverviewReducer);
  const { duration, dateRange } = useAppSelector(state => state.reportingReducer);

  // Add type checking before mapping
  const labels = Array.isArray(jsonData) ? jsonData.map(item => item.name) : [];
  const actualDays = Array.isArray(jsonData)
    ? jsonData.map(item => {
        const value = typeof item.value === 'number' ? item.value : parseFloat(item.value || '0');
        return (isNaN(value) ? 0 : value).toString();
      })
    : [];
  const estimatedDays = Array.isArray(jsonData)
    ? jsonData.map(item => {
        const value =
          typeof item.estimated_value === 'number'
            ? item.estimated_value
            : parseFloat(item.estimated_value || '0');
        return (isNaN(value) ? 0 : value).toString();
      })
    : [];

  // Format date helper
  const formatDate = (date: Date): string => {
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  // Chart data with colors
  const data = {
    labels,
    datasets: [
      {
        label: 'Estimated Days',
        data: estimatedDays,
        backgroundColor: CHART_COLORS.planned,
        ...CHART_BAR,
      },
      {
        label: 'Actual Days',
        data: actualDays,
        backgroundColor: CHART_COLORS.actual,
        ...CHART_BAR,
      },
    ],
  };

  const axis = getChartAxis(themeMode === 'dark');

  // Chart options
  const options = {
    maintainAspectRatio: false,
    responsive: true,
    plugins: {
      tooltip: {
        ...CHART_TOOLTIP,
        callbacks: {
          footer: (items: any[]) => {
            if (items.length > 0) {
              const project = jsonData[items[0].dataIndex];
              if (project.end_date) {
                const endDate = new Date(project.end_date);
                return 'Ends On: ' + formatDate(endDate);
              }
            }
            return '';
          },
        },
      },
      datalabels: {
        color: axis.text,
        anchor: 'end' as const,
        align: 'end' as const,
        offset: 0,
        font: axis.font,
      },
      legend: {
        display: true,
        position: 'top' as const,
        align: 'start' as const,
        labels: getChartLegendLabels(axis.text),
      },
    },
    scales: {
      x: {
        type: 'category' as const,
        title: {
          display: true,
          text: 'Project',
          align: 'end' as const,
          color: axis.text,
          font: axis.font,
        },
        ticks: {
          maxRotation: 45,
          minRotation: 0,
          padding: 5,
          color: axis.text,
          font: axis.font,
          autoSkip: false, // Don't skip labels
        },
        grid: { display: false },
        border: { color: axis.grid },
      },
      y: {
        type: 'linear' as const,
        title: {
          display: true,
          text: 'Days',
          align: 'end' as const,
          color: axis.text,
          font: axis.font,
        },
        ticks: {
          precision: 0, // Show whole numbers
          color: axis.text,
          font: axis.font,
        },
        grid: { color: axis.grid },
        border: { display: false },
      },
    },
    layout: {
      padding: {
        left: 10,
        right: 10,
        top: 20,
        bottom: 10,
      },
    },
  };

  const fetchChartData = async () => {
    try {
      setLoading(true);
      const selectedTeams = teams.filter(team => team.selected);
      const selectedProjects = filterProjects.filter(project => project.selected);
      const selectedCategories = categories.filter(category => category.selected);

      // Validate primary filters - show empty chart if any required filter is not met
      // This matches backend logic which returns no data when primary filters are empty
      const hasInvalidFilters =
        selectedProjects.length === 0 || // Projects are required
        selectedTeams.length === 0 || // Teams are required
        (selectedCategories.length === 0 && !noCategory); // Categories required unless "No Category" is checked

      if (hasInvalidFilters) {
        setJsonData([]);
        setChartWidth(window.innerWidth - 250);
        return;
      }

      const body = {
        type: type === 'WORKING_DAYS' ? 'WORKING_DAYS' : 'MAN_DAYS',
        teams: selectedTeams.map(t => t.id),
        categories: selectedCategories.map(c => c.id),
        selectNoCategory: noCategory,
        projects: selectedProjects.map(p => p.id),
        duration: duration,
        date_range: dateRange,
        billable,
      };
      const res = await reportingTimesheetApiService.getProjectEstimatedVsActual(body, archived);
      if (res.done) {
        // Ensure res.body is an array before setting it
        const dataArray = Array.isArray(res.body) ? res.body : [];
        setJsonData(dataArray);

        // Update chart dimensions based on data
        if (dataArray.length) {
          const containerWidth = window.innerWidth - 350;

          // FIXED: Better calculation for chart width
          // Each project group needs space for 2 bars + gap + label
          // Minimum 100px per project group (2 bars of ~40px each + spacing)
          const MIN_SPACE_PER_PROJECT = 100;
          const PADDING = 100; // Extra padding for labels and margins

          const calculatedWidth = dataArray.length * MIN_SPACE_PER_PROJECT + PADDING;

          // Use the larger of calculated width or container width
          const finalWidth = Math.max(calculatedWidth, containerWidth, 1080);

          setChartWidth(finalWidth);
        } else {
          // Default width when no data
          setChartWidth(window.innerWidth - 250);
        }
      }
    } catch (error) {
      logger.error('Error fetching chart data:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setChartHeight(window.innerHeight - 300);
    fetchChartData();
  }, [
    teams,
    categories,
    filterProjects,
    duration,
    dateRange,
    billable,
    archived,
    type,
    noCategory,
  ]);

  const exportChart = () => {
    if (chartRef.current) {
      // Get the canvas element
      const canvas = chartRef.current.canvas;

      // Create a temporary canvas to draw with background
      const tempCanvas = document.createElement('canvas');
      const tempCtx = tempCanvas.getContext('2d');
      if (!tempCtx) {
        console.error('Failed to get canvas context');
        return;
      }

      // Set dimensions
      tempCanvas.width = canvas.width;
      tempCanvas.height = canvas.height;

      // Fill background based on theme
      tempCtx.fillStyle = themeMode === 'dark' ? '#191b21' : '#ffffff';
      tempCtx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);

      // Draw the original chart on top
      tempCtx.drawImage(canvas, 0, 0);

      // Create download link
      const link = document.createElement('a');
      link.download = 'estimated-vs-actual-time-sheet.png';
      link.href = tempCanvas.toDataURL('image/png');
      link.click();
    } else {
      console.error('Chart ref is null');
    }
  };

  useImperativeHandle(ref, () => ({
    exportChart,
  }));

  return (
    <div style={{ position: 'relative' }}>
      {/* Outer container with horizontal scroll */}
      <div
        style={{
          width: '100%',
          position: 'relative',
          overflowX: 'auto',
          overflowY: 'hidden',
        }}
      >
        {/* Chart container with dynamic width */}
        <div
          style={{
            width: `${chartWidth}px`,
            height: `${chartHeight}px`,
            minWidth: '100%', // Changed from 'max-content' to ensure minimum width
          }}
        >
          <Bar
            ref={chartRef}
            data={data}
            options={options}
            width={chartWidth}
            height={chartHeight}
          />
        </div>
      </div>
    </div>
  );
});

EstimatedVsActualTimeSheet.displayName = 'EstimatedVsActualTimeSheet';

export default EstimatedVsActualTimeSheet;
