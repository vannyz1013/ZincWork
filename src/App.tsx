import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Shell } from './ui/Shell';
import { Portfolio } from './pages/Portfolio';
import { ProjectLayout } from './pages/project/context';
import { Overview } from './pages/project/Overview';
import { Design } from './pages/project/Design';
import { BlockPage } from './pages/project/Block';
import { RevisionPage } from './pages/project/Revision';
import { Specs } from './pages/project/Specs';
import { IssuePage, Issues } from './pages/project/Issues';
import { DecisionPage, Decisions } from './pages/project/Decisions';
import { ReviewPage, Reviews } from './pages/project/Reviews';
import { History } from './pages/project/History';
import { ImportPage } from './pages/project/Import';
import { NotePage } from './pages/project/NotePage';
import { FailureLibrary, FailurePage } from './pages/Failures';
import { Tradeoff } from './pages/Tradeoff';
import { Settings } from './pages/Settings';

/** Hash routing keeps deep links working from any static host or installed PWA. */
export function App() {
  return (
    <HashRouter>
      <Shell>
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
      </Shell>
    </HashRouter>
  );
}
