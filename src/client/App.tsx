import React from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { MiniConsolePage } from './pages/MiniConsolePage.tsx';
import { WebShowcasePage } from './pages/WebShowcasePage.tsx';

export function App() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/console" element={<MiniConsolePage />} />
        <Route path="/" element={<WebShowcasePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  );
}
