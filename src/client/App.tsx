import React, { Suspense, lazy } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { MiniConsolePage } from './pages/MiniConsolePage.tsx';

const AdventureStage1Page = lazy(() =>
  import('./pages/AdventureStage1Page.tsx').then((m) => ({ default: m.AdventureStage1Page }))
);
const CampaignDetailPage = lazy(() =>
  import('./pages/CampaignDetailPage.tsx').then((m) => ({ default: m.CampaignDetailPage }))
);
const CampaignsHubPage = lazy(() =>
  import('./pages/CampaignsHubPage.tsx').then((m) => ({ default: m.CampaignsHubPage }))
);
const IamPanelPage = lazy(() =>
  import('./pages/IamPanelPage.tsx').then((m) => ({ default: m.IamPanelPage }))
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage.tsx').then((m) => ({ default: m.ProfilePage }))
);
const TemplatesLibraryPage = lazy(() =>
  import('./pages/TemplatesLibraryPage.tsx').then((m) => ({ default: m.TemplatesLibraryPage }))
);
const WebShowcasePage = lazy(() =>
  import('./pages/WebShowcasePage.tsx').then((m) => ({ default: m.WebShowcasePage }))
);

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { loading, user, needsBootstrap } = useAuth();
  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-sm font-display">
        Carregando RPG Desk...
      </div>
    );
  }
  if (needsBootstrap || !user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function GuestOnlyRoute({ children }: { children: React.ReactNode }) {
  const { loading, user, needsBootstrap } = useAuth();
  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-sm font-display">
        Carregando RPG Desk...
      </div>
    );
  }
  if (!needsBootstrap && user) {
    return <Navigate to="/campaigns" replace />;
  }
  return <>{children}</>;
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/console" element={<MiniConsolePage />} />
      <Route path="/showcase" element={<WebShowcasePage />} />
      <Route
        path="/login"
        element={
          <GuestOnlyRoute>
            <AuthPage />
          </GuestOnlyRoute>
        }
      />
      <Route
        path="/campaigns"
        element={
          <ProtectedRoute>
            <CampaignsHubPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/campaigns/:id"
        element={
          <ProtectedRoute>
            <CampaignDetailPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/adventures/:id"
        element={
          <ProtectedRoute>
            <AdventureStage1Page />
          </ProtectedRoute>
        }
      />
      <Route
        path="/templates"
        element={
          <ProtectedRoute>
            <TemplatesLibraryPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/iam"
        element={
          <ProtectedRoute>
            <IamPanelPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/perfil"
        element={
          <ProtectedRoute>
            <ProfilePage />
          </ProtectedRoute>
        }
      />
      <Route path="/" element={<Navigate to="/campaigns" replace />} />
      <Route path="*" element={<Navigate to="/campaigns" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <Suspense
          fallback={
            <div className="min-h-dvh flex items-center justify-center text-sm font-display">
              Carregando módulo da mesa...
            </div>
          }
        >
          <AppRoutes />
        </Suspense>
      </AuthProvider>
    </HashRouter>
  );
}
