import { Typography } from '@/shared/antd-imports';

type AuthPageHeaderProp = {
  title?: string;
  description: string;
};

// this page header used in only in auth pages
const AuthPageHeader = ({ title, description }: AuthPageHeaderProp) => {
  return (
    <div style={{ marginBottom: 24 }}>
      {title && <h1 className="wl-auth-title">{title}</h1>}
      <Typography.Text type="secondary" style={{ display: 'block' }}>
        {description}
      </Typography.Text>
    </div>
  );
};

export default AuthPageHeader;
