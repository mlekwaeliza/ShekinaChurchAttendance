import React, { useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { useToast } from '../context/ToastContext';
import FinanceView from '../components/admin/FinanceView';
import AnalyticsView from '../components/admin/AnalyticsView';

// Both administrators and accountants use the same finance workspace. Existing
// dashboard/finance route bookmarks remain valid without a second competing UI.
export default function AccountantDashboard() {
  const { tab } = useParams();
  const { showToast } = useToast();
  const showMessage = useCallback((message) => showToast({ type: 'info', message }), [showToast]);
  if (tab === 'analytics') return <AnalyticsView />;
  return <FinanceView showMessage={showMessage} userRole="accountant" />;
}
