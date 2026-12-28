import { Flex, theme } from '@/shared/antd-imports';

const { useToken } = theme;

/** Decorative backdrop of the locked timesheet preview: rows of a review queue. */
const TimesheetPreviewMockup = () => {
  const { token } = useToken();
  const bar = (width: number | string) => (
    <span
      style={{
        display: 'block',
        width,
        height: 10,
        borderRadius: 4,
        background: token.colorFillSecondary,
      }}
    />
  );
  return (
    <Flex vertical gap={8} style={{ padding: 8 }}>
      {Array.from({ length: 8 }, (_, row) => (
        <Flex
          key={row}
          align="center"
          justify="space-between"
          style={{
            padding: 14,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadius,
            background: token.colorBgContainer,
          }}
        >
          {bar(140)}
          {bar(60)}
          {bar(60)}
          {bar(90)}
        </Flex>
      ))}
    </Flex>
  );
};

export default TimesheetPreviewMockup;
