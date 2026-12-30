import React, { useEffect, useState, useCallback } from "react";
import {
  Card,
  Typography,
  Table,
  Tag,
  Spin,
  Alert,
  Empty,
  Flex,
  Pagination,
  theme,
} from "@/shared/antd-imports";
import { FileDoneOutlined } from "@/shared/antd-imports";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import clientPortalAPI from "@/services/api";
import { UnavailableState } from "@/components/v2/UnavailableState";
import { isBillingForbiddenResponse } from "@/utils/stepUp";
import { useResponsive } from "@/hooks/useResponsive";
import {
  formatInvoiceCurrency,
  getInvoiceDisplayStatus,
  getInvoiceStatusColor,
  getInvoiceStatusText,
  getPartialPaymentSummary,
} from "@/utils/invoiceStatus";
import { ClientInvoice } from "@/types";
import type { TableProps } from "antd/lib";

const { Title, Text } = Typography;

const InvoicesPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isMobile } = useResponsive();
  const { token } = theme.useToken();
  const [invoices, setInvoices] = useState<ClientInvoice[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [billingForbidden, setBillingForbidden] = useState(false);
  const [totalInvoices, setTotalInvoices] = useState(0);
  const [paging, setPaging] = useState({ page: 1, limit: 10 });

  const fetchInvoices = useCallback(async () => {
    let redirecting = false;
    try {
      setIsLoading(true);
      setError(null);
      setBillingForbidden(false);
      const response = await clientPortalAPI.getInvoices(paging);

      if (response.done) {
        const data = response.body as { invoices?: ClientInvoice[]; total?: number };
        const rows = data.invoices || [];
        const total = data.total || 0;
        if (rows.length === 0 && total > 0) {
          const lastValidPage = Math.max(1, Math.ceil(total / paging.limit));
          if (lastValidPage !== paging.page) {
            redirecting = true;
            setPaging(prev => ({ ...prev, page: lastValidPage }));
            return;
          }
        }
        setInvoices(rows);
        setTotalInvoices(total);
      } else {
        setError(t('invoices.errorLoading'));
      }
    } catch (err) {
      const axiosErr = err as { response?: { status?: number; data?: unknown } };
      if (isBillingForbiddenResponse(axiosErr.response?.status, axiosErr.response?.data)) {
        setBillingForbidden(true);
        return;
      }
      setError(t('invoices.errorLoadingDescription'));
      console.error("Invoices API error:", err);
    } finally {
      if (!redirecting) {
        setIsLoading(false);
      }
    }
  }, [t, paging]);

  useEffect(() => {
    fetchInvoices();
  }, [fetchInvoices]);

  const formatAmount = (invoice: ClientInvoice) =>
    formatInvoiceCurrency(invoice.amount, invoice.currency);

  // Handle loading state
  if (isLoading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 400 }}>
        <Spin size="large" />
      </div>
    );
  }

  if (billingForbidden) {
    return <UnavailableState onBack={() => navigate('/dashboard')} />;
  }

  // Handle error state
  if (error) {
    return (
      <div>
        <div style={{ marginBottom: 24 }}>
          <Title level={4} style={{ marginBottom: 4 }}>
            <FileDoneOutlined style={{ marginRight: 8 }} />
            {t('invoices.title')}
          </Title>
          <Text type="secondary">{t('invoices.description')}</Text>
        </div>
        <Alert message={t('invoices.errorLoading')} description={error} type="error" showIcon />
      </div>
    );
  }

  // Handle empty state
  if (!invoices || invoices.length === 0) {
    return (
      <div>
        <div style={{ marginBottom: 24 }}>
          <Title level={3} style={{ marginBottom: 4 }}>
            <FileDoneOutlined style={{ marginRight: 8 }} />
            {t('invoices.title')}
          </Title>
          <Text type="secondary">{t('invoices.description')}</Text>
        </div>
        <Card>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t('invoices.noInvoicesYet')}
          />
        </Card>
      </div>
    );
  }

  const pagination = {
    size: "small" as const,
    current: paging.page,
    pageSize: paging.limit,
    total: totalInvoices,
    showSizeChanger: true,
    onChange: (page: number, limit: number) => setPaging({ page, limit }),
  };

  const columns: TableProps["columns"] = [
    {
      key: "invoiceNumber",
      title: t('invoices.invoiceNo'),
      render: (record) => <Text strong>{record.invoiceNumber}</Text>,
      onCell: () => ({
        style: { minWidth: 140 },
      }),
    },
    {
      key: "serviceName",
      title: t('invoices.service'),
      render: (record) => <Text>{record.serviceName || "-"}</Text>,
      onCell: () => ({
        style: { minWidth: 200 },
      }),
    },
    {
      key: "amount",
      title: t('invoices.amount'),
      render: (record: ClientInvoice) => {
        const partialSummary = getPartialPaymentSummary(record);
        return (
          <Flex vertical gap={2}>
            <Text strong>{formatAmount(record)}</Text>
            {partialSummary && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t("invoices.paidAndRemaining", {
                  paid: formatInvoiceCurrency(partialSummary.paid, record.currency),
                  remaining: formatInvoiceCurrency(partialSummary.remaining, record.currency),
                  defaultValue: "{{paid}} paid · {{remaining}} remaining",
                })}
              </Text>
            )}
          </Flex>
        );
      },
      onCell: () => ({
        style: { minWidth: 160 },
      }),
    },
    {
      key: "status",
      title: t('invoices.status'),
      render: (record: ClientInvoice) => {
        const displayStatus = getInvoiceDisplayStatus(record);
        return <Tag color={getInvoiceStatusColor(displayStatus)}>{getInvoiceStatusText(displayStatus, t)}</Tag>;
      },
      width: 140,
    },
    {
      key: "dueDate",
      title: t('invoices.dueDate'),
      render: (record) => (
        <Text>
          {record.dueDate ? new Date(record.dueDate).toLocaleDateString() : "-"}
        </Text>
      ),
      width: 150,
    },
  ];

  return (
    <div>
      {/* Header */}
      <div style={{ marginBottom: 24 }}>
        <Title level={4} style={{ marginBottom: 4 }}>
          <FileDoneOutlined style={{ marginRight: 8 }} />
          {t('invoices.title')}
        </Title>
        <Text type="secondary">{t('invoices.description')}</Text>
      </div>

      {isMobile ? (
        <Flex vertical gap={10}>
          {invoices.map(invoice => {
            const displayStatus = getInvoiceDisplayStatus(invoice);
            const partialSummary = getPartialPaymentSummary(invoice);
            return (
              <Card key={invoice.id} size="small" styles={{ body: { padding: 0 } }} style={{ overflow: "hidden" }}>
                <button
                  type="button"
                  onClick={() => navigate(`/invoices/${invoice.id}`)}
                  className="portal-brand-hover"
                  style={{
                    width: "100%",
                    padding: "12px 14px",
                    border: "none",
                    background: "transparent",
                    color: token.colorText,
                    textAlign: "start",
                    cursor: "pointer",
                  }}
                >
                  <Flex justify="space-between" gap={12}>
                    <Text strong style={{ overflowWrap: "anywhere" }}>{invoice.invoiceNumber}</Text>
                    <Flex vertical align="end" gap={2}>
                      <Text strong>{formatAmount(invoice)}</Text>
                      {partialSummary && (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {t("invoices.paidAndRemaining", {
                            paid: formatInvoiceCurrency(partialSummary.paid, invoice.currency),
                            remaining: formatInvoiceCurrency(partialSummary.remaining, invoice.currency),
                            defaultValue: "{{paid}} paid · {{remaining}} remaining",
                          })}
                        </Text>
                      )}
                    </Flex>
                  </Flex>
                  <Flex justify="space-between" align="center" gap={12} style={{ marginTop: 6 }}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {t("invoices.dueDate", { defaultValue: "Due Date" })}:{" "}
                      {invoice.dueDate ? new Date(invoice.dueDate).toLocaleDateString() : "-"}
                    </Text>
                    <Tag color={getInvoiceStatusColor(displayStatus)} style={{ marginInlineEnd: 0 }}>
                      {getInvoiceStatusText(displayStatus, t)}
                    </Tag>
                  </Flex>
                </button>
              </Card>
            );
          })}
          {totalInvoices > paging.limit && <Pagination {...pagination} simple align="center" />}
        </Flex>
      ) : (
        <Card size="small" styles={{ body: { padding: 0 } }}>
          <Table
            columns={columns}
            dataSource={invoices}
            rowKey="id"
            size="small"
            pagination={pagination}
            scroll={{ x: "max-content" }}
            onRow={(record) => ({
              onClick: () => navigate(`/invoices/${record.id}`),
              style: { cursor: "pointer" },
            })}
          />
        </Card>
      )}
    </div>
  );
};

export default InvoicesPage;
