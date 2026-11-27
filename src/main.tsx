import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, NavLink, Route, Routes } from 'react-router-dom';

import { DrillView } from './views/DrillView.tsx';
import { LibraryView } from './views/LibraryView.tsx';
import { DomainView } from './views/DomainView.tsx';
import { DeckView } from './views/DeckView.tsx';
import { ImportView } from './views/ImportView.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { TestView } from './views/TestView.tsx';
import { TestsView } from './views/TestsView.tsx';
import { TestingCentreView } from './views/TestingCentreView.tsx';
import { LevelSittingView } from './views/LevelSittingView.tsx';
import { TrendsView } from './views/TrendsView.tsx';
import { TriageView } from './views/TriageView.tsx';
import { useAppState } from './lib/hooks.ts';
import './styles.css';

const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: true } },
});

function Nav() {
  const { data } = useAppState();
  const pending = data?.triagePending ?? 0;

  return (
    <nav className="nav">
      <NavLink to="/" className="nav__brand">
        Active<span>Learn</span>
      </NavLink>
      <NavLink to="/" end className={({ isActive }) => `nav__link${isActive ? ' is-active' : ''}`}>
        Library
      </NavLink>
      <NavLink to="/import" className={({ isActive }) => `nav__link${isActive ? ' is-active' : ''}`}>
        Import
      </NavLink>
      <NavLink to="/triage" className={({ isActive }) => `nav__link${isActive ? ' is-active' : ''}`}>
        {/* A to-do count, not a drill count. This one is honest work waiting. */}
        Triage{pending > 0 ? ` (${pending})` : ''}
      </NavLink>
      {/* Graded tests only exist when the optional class app is configured. */}
      {data?.classApp ? (
        <NavLink to="/tests" className={({ isActive }) => `nav__link${isActive ? ' is-active' : ''}`}>
          Tests
        </NavLink>
      ) : null}
      <NavLink to="/centre" className={({ isActive }) => `nav__link${isActive ? ' is-active' : ''}`}>
        Testing Centre
      </NavLink>
      <NavLink to="/trends" className={({ isActive }) => `nav__link${isActive ? ' is-active' : ''}`}>
        Trends
      </NavLink>
      <NavLink to="/settings" className={({ isActive }) => `nav__link${isActive ? ' is-active' : ''}`}>
        Settings
      </NavLink>
    </nav>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <div className="page">
          <Nav />
          <main className="body">
            <Routes>
              <Route path="/" element={<LibraryView />} />
              <Route path="/domain/:id" element={<DomainView />} />
              <Route path="/deck/:id" element={<DeckView />} />
              <Route path="/import" element={<ImportView />} />
              <Route path="/import/:id" element={<ImportView />} />
              <Route path="/triage" element={<TriageView />} />
              <Route path="/drill" element={<DrillView />} />
              <Route path="/test" element={<TestView />} />
              <Route path="/tests" element={<TestsView />} />
              <Route path="/centre" element={<TestingCentreView />} />
              <Route path="/centre/sitting/:id" element={<LevelSittingView />} />
              <Route path="/trends" element={<TrendsView />} />
              <Route path="/settings" element={<SettingsView />} />
            </Routes>
          </main>
        </div>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
