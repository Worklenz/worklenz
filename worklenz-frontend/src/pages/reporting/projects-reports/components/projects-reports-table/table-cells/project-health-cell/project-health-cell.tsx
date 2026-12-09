import { Badge, Dropdown, Flex, MenuProps, Typography } from '@/shared/antd-imports';
import { DownOutlined } from '@/shared/antd-imports';
import { colors } from '@/styles/colors';
import './project-health-cell.css';
import { useTranslation } from 'react-i18next';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import { themeWiseColor } from '@utils/themeWiseColor';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { setProjectHealth } from '@/features/reporting/projectReports/project-reports-slice';

interface HealthStatusDataType {
  value: string;
  label: string;
  color: string;
  projectId: string;
}

const ProjectHealthCell = ({ value, label, color, projectId }: HealthStatusDataType) => {
  const { t } = useTranslation('reporting-projects');
  const dispatch = useAppDispatch();
  const { socket } = useSocket();
  const { projectHealths, loading } = useAppSelector(state => state.projectHealthReducer);
  const themeMode = useAppSelector(state => state.themeReducer.mode);

  const projectHealth = projectHealths.find(status => status.id === value) || {
    color_code: color,
    id: value,
    name: label,
  };

  const healthOptions = projectHealths.map(status => ({
    key: status.id,
    value: status.id,
    label: (
      <Typography.Text style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <Badge color={status.color_code} /> {t(`${status.name}`)}
      </Typography.Text>
    ),
  }));

  const onClick: MenuProps['onClick'] = e => {
    const selectedHealth = projectHealths.find(status => status.id === e.key);
    if (!selectedHealth || !projectId) return;

    dispatch(
      setProjectHealth({
        id: projectId,
        health_id: selectedHealth.id,
        name: selectedHealth.name,
        color_code: selectedHealth.color_code,
      })
    );

    socket?.emit(
      SocketEvents.PROJECT_HEALTH_CHANGE.toString(),
      JSON.stringify({
        project_id: projectId,
        health_id: selectedHealth.id,
      })
    );
  };

  if (loading || projectHealths.length === 0) {
    return (
      <Flex
        gap={6}
        align="center"
        style={{
          width: 'fit-content',
          borderRadius: 24,
          paddingInline: 8,
          height: 30,
          backgroundColor: projectHealth?.color_code || colors.transparent,
 color: themeWiseColor(colors.darkGray, colors.white, themeMode),       
    cursor: 'default',
        }}
      >
        <Typography.Text
          style={{
            textTransform: 'capitalize',
            color: themeWiseColor(colors.darkGray, colors.white, themeMode),
            fontSize: 13,
          }}
        >
          {projectHealth?.name}
        </Typography.Text>
        <DownOutlined />
      </Flex>
    );
  }

  return (
    <Dropdown
      overlayClassName="project-health-dropdown"
      menu={{ items: healthOptions, onClick }}
      placement="bottomRight"
      trigger={['click']}
    >
      <Flex
        gap={6}
        align="center"
        style={{
          width: 'fit-content',
          borderRadius: 24,
          paddingInline: 8,
          height: 30,
          backgroundColor: projectHealth?.color_code || colors.transparent,
          color: themeWiseColor(colors.darkGray, colors.white, themeMode),  
          cursor: 'pointer',
        }}
      >
        <Typography.Text
          style={{
            textTransform: 'capitalize',
 color: themeWiseColor(colors.darkGray, colors.white, themeMode),
             fontSize: 13,
          }}
        >
          {projectHealth?.name}
        </Typography.Text>

        <DownOutlined />
      </Flex>
    </Dropdown>
  );
};

export default ProjectHealthCell;
