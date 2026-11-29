import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Loading } from './components/ui';
import { api, ApiError } from './lib/api';
import { SessionContext, type Me } from './lib/session';
import { BillingPage } from './pages/Billing';
import { CalendarPage } from './pages/Calendar';
import { ChangePasswordPage, LoginPage } from './pages/Login';
import { InvoicePrintPage } from './pages/InvoicePrint';
import { PatientPage } from './pages/Patient';
import { PatientsPage } from './pages/Patients';
import { ReportsPage } from './pages/Reports';
import { SettingsPage } from './pages/Settings';
import { TodayPage } from './pages/Today';

function Authed({ children, bare }: { children: ReactNode; bare?: boolean }) {
  const location = useLocation();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/auth/me'), retry: false, staleTime: 60_000 });
  if (me.isLoading) return <div className="center-page"><Loading /></div>;
  if (me.error instanceof ApiError && me.error.status === 401) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  if (!me.data) return <div className="center-page"><Loading /></div>;
  if (me.data.user.must_change_password) return <ChangePasswordPage forced />;
  return (
    <SessionContext.Provider value={me.data}>
      {bare ? children : <Layout>{children}</Layout>}
    </SessionContext.Provider>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/print/invoice/:id" element={<Authed bare><InvoicePrintPage /></Authed>} />
      <Route path="/" element={<Authed><TodayPage /></Authed>} />
      <Route path="/calendar" element={<Authed><CalendarPage /></Authed>} />
      <Route path="/patients" element={<Authed><PatientsPage /></Authed>} />
      <Route path="/patients/:id" element={<Authed><PatientPage /></Authed>} />
      <Route path="/billing" element={<Authed><BillingPage /></Authed>} />
      <Route path="/reports" element={<Authed><ReportsPage /></Authed>} />
      <Route path="/settings" element={<Authed><SettingsPage /></Authed>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
