import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Shell } from './ui/Shell';
import { Portfolio } from './pages/Portfolio';
import { ProjectLayout } from './pages/project/context';
import { Overview } from './pages/project/Overview';

/*
 * The portfolio and project overview load with the app; every other page is its own
 * chunk. Once the app is idle, all chunks are fetched anyway, so the service worker
 * caches them and every page still works offline after the first online visit.
 */
const chunks = {
  design: () => import('./pages/project/Design'),
  block: () => import('./pages/project/Block'),
  revision: () => import('./pages/project/Revision'),
  specs: () => import('./pages/project/Specs'),
  issues: () => import('./pages/project/Issues'),
  decisions: () => import('./pages/project/Decisions'),
  reviews: () => import('./pages/project/Reviews'),
  history: () => import('./pages/project/History'),
  importSim: () => import('./pages/project/Import'),
  note: () => import('./pages/project/NotePage'),
  failures: () => import('./pages/Failures'),
  tradeoff: () => import('./pages/Tradeoff'),
  settings: () => import('./pages/Settings'),
};

function page<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(async () => ({ default: (await load())[name] as ComponentType }));
}

const Design = page(chunks.design, 'Design');
const BlockPage = page(chunks.block, 'BlockPage');
const RevisionPage = page(chunks.revision, 'RevisionPage');
const Specs = page(chunks.specs, 'Specs');
const Issues = page(chunks.issues, 'Issues');
const IssuePage = page(chunks.issues, 'IssuePage');
const Decisions = page(chunks.decisions, 'Decisions');
const DecisionPage = page(chunks.decisions, 'DecisionPage');
const Reviews = page(chunks.reviews, 'Reviews');
const ReviewPage = page(chunks.reviews, 'ReviewPage');
const History = page(chunks.history, 'History');
const ImportPage = page(chunks.importSim, 'ImportPage');
const NotePage = page(chunks.note, 'NotePage');
const FailureLibrary = page(chunks.failures, 'FailureLibrary');
const FailurePage = page(chunks.failures, 'FailurePage');
const Tradeoff = page(chunks.tradeoff, 'Tradeoff');
const Settings = page(chunks.settings, 'Settings');

function usePrefetchPages() {
  useEffect(() => {
    const run = () => Object.values(chunks).forEach((load) => void load().catch(() => undefined));
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(run);
      return () => w.cancelIdleCallback?.(id);
    }
    const t = setTimeout(run, 1500);
    return () => clearTimeout(t);
  }, []);
}

/** Hash routing keeps deep links working from any static host or installed PWA. */
export function App() {
  usePrefetchPages();
  return (
    <HashRouter>
      <Shell>
        <Suspense fallback={<div className="page faint small">Loading…</div>}>
          <Routes>
            <Route path="/" element={<Portfolio />} />
            <Route path="/p/:pid" element={<ProjectLayout />}>
              <Route index element={<Overview />} />
              <Route path="design" element={<Design />} />
              <Route path="specs" element={<Specs />} />
              <Route path="b/:bid" element={<BlockPage />} />
              <Route path="r/:rid" element={<RevisionPage />} />
              <Route path="n/:nid" element={<NotePage />} />
              <Route path="issues" element={<Issues />} />
              <Route path="issues/:iid" element={<IssuePage />} />
              <Route path="decisions" element={<Decisions />} />
              <Route path="decisions/:did" element={<DecisionPage />} />
              <Route path="reviews" element={<Reviews />} />
              <Route path="reviews/:rvid" element={<ReviewPage />} />
              <Route path="history" element={<History />} />
              <Route path="import" element={<ImportPage />} />
            </Route>
            <Route path="/failures" element={<FailureLibrary />} />
            <Route path="/failures/:fid" element={<FailurePage />} />
            <Route path="/tradeoffs" element={<Tradeoff />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </Shell>
    </HashRouter>
  );
}
