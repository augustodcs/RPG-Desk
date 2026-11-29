import React from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { AdventureStage1Page } from './pages/AdventureStage1Page.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { CampaignDetailPage } from './pages/CampaignDetailPage.tsx';
import { CampaignsHubPage } from './pages/CampaignsHubPage.tsx';
import { IamPanelPage } from './pages/IamPanelPage.tsx';
import { MiniConsolePage } from './pages/MiniConsolePage.tsx';
import { ProfilePage } from './pages/ProfilePage.tsx';
import { TemplatesLibraryPage } from './pages/TemplatesLibraryPage.tsx';
import { WebShowcasePage } from './pages/WebShowcasePage.tsx';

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
        <AppRoutes />
      </AuthProvider>
    </HashRouter>
  );
}
