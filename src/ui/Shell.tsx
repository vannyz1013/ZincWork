import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Link, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { getDB } from '../db/db';
import { Icon } from './icons';
import { SearchPalette } from './entity';
import { SafetyStatus } from './SafetyStatus';
import { Toasts } from './primitives';
import { ErrorBoundary } from './ErrorBoundary';
import { BrandMark } from './BrandMark';

const LAST_PROJECT_KEY = 'zincwork.lastProject';

export function rememberProject(id: string) {
  try {
    localStorage.setItem(LAST_PROJECT_KEY, id);
  } catch {
    /* storage may be unavailable */
  }
}
function lastProject(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}

export function Shell({ children }: { children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const loc = useLocation();
  const m = useMatch('/p/:pid/*');
  const pid = m?.params.pid ?? null;
  useEffect(() => setDrawer(false), [loc.pathname]);
  useEffect(() => {
    if (pid) rememberProject(pid);
  }, [pid]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const contextId = pid ?? lastProject();
  const project = useLiveQuery(async () => (contextId ? ((await getDB().projects.get(contextId)) ?? null) : null), [contextId]);
  const counts = useLiveQuery(async () => {
    const db = getDB();
    const openIssues = project ? await db.issues.where('projectId').equals(project.id).filter((i) => i.status === 'open' || i.status === 'investigating').count() : 0;
    const openFindings = project ? await db.findings.where('projectId').equals(project.id).filter((f) => f.status === 'open').count() : 0;
    return { failures: await db.failures.count(), openIssues, openFindings };
  }, [project?.id]);

  const P = project ? `/p/${project.id}` : null;

  return (
    <div className={`shell ${drawer ? 'drawer' : ''}`} onClick={(e) => drawer && e.target === e.currentTarget && setDrawer(false)}>
      <aside className="side" aria-label="Navigation">
        <Link to="/" className="brand">
          <BrandMark />
          <div className="brand-text">
            <div className="brand-name">
              zinc<span className="brand-work">work</span>
            </div>
            <div className="brand-sub">analog ic design workspace</div>
          </div>
        </Link>

        <nav className="nav">
          <NavLink to="/" end>
            <Icon name="portfolio" /> Portfolio
          </NavLink>
          <NavLink to="/failures">
            <Icon name="failure" /> Failure Library
            {counts && <span className="count">{counts.failures}</span>}
          </NavLink>
          <NavLink to="/tradeoffs">
            <Icon name="tradeoff" /> Trade-off Studio
          </NavLink>
        </nav>

        {project && P && (
          <>
            <div className="nav-label upper">Project</div>
            <Link to={P} className="proj-switch" title="Open project overview">
              <span className="code-tag">{project.code || '—'}</span>
              <span className="ellipsis grow">{project.name}</span>
            </Link>
            <nav className="nav">
              <NavLink to={P} end>
                <Icon name="overview" /> Overview
              </NavLink>
              <NavLink to={`${P}/design`}>
                <Icon name="design" /> Design
              </NavLink>
              <NavLink to={`${P}/specs`}>
                <Icon name="spec" /> Specifications
              </NavLink>
              <NavLink to={`${P}/import`}>
                <Icon name="upload" /> Import simulation
              </NavLink>
              <NavLink to={`/tradeoffs?project=${project.id}`} className={() => ''}>
                <Icon name="tradeoff" /> Compare revisions
              </NavLink>
              <NavLink to={`${P}/issues`}>
                <Icon name="issue" /> Issues
                {!!counts?.openIssues && <span className="count">{counts.openIssues}</span>}
              </NavLink>
              <NavLink to={`${P}/decisions`}>
                <Icon name="decision" /> Decisions
              </NavLink>
              <NavLink to={`${P}/reviews`}>
                <Icon name="review" /> Reviews
                {!!counts?.openFindings && <span className="count">{counts.openFindings}</span>}
              </NavLink>
              <NavLink to={`${P}/history`}>
                <Icon name="history" /> History
              </NavLink>
            </nav>
          </>
        )}

        <div className="side-foot">
          <SafetyStatus />
          <nav className="nav" style={{ padding: 0 }}>
            <NavLink to="/settings">
              <Icon name="settings" /> Settings & backup
            </NavLink>
          </nav>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="btn ghost icon menu-toggle" aria-label="Menu" onClick={() => setDrawer(true)}>
            <Icon name="menu" />
          </button>
          <Crumbs />
          <button className="searchbtn" onClick={() => setPalette(true)} aria-label="Search">
            <Icon name="search" />
            <span className="label">Search everything</span>
            <span className="kbd">Ctrl K</span>
          </button>
        </header>
        <main className="content">
          <ErrorBoundary resetKey={loc.pathname}>{children}</ErrorBoundary>
        </main>
      </div>
      {palette && <SearchPalette onClose={() => setPalette(false)} />}
      <Toasts />
    </div>
  );
}

/** Breadcrumbs derived from the route + live titles. */
function Crumbs() {
  const loc = useLocation();
  const nav = useNavigate();
  const parts = loc.pathname.split('/').filter(Boolean);
  const data = useLiveQuery(async () => {
    const db = getDB();
    const out: { label: string; to?: string }[] = [];
    if (parts[0] === 'p' && parts[1]) {
      const p = await db.projects.get(parts[1]);
      out.push({ label: 'Portfolio', to: '/' });
      out.push({ label: p?.code || p?.name || 'Project', to: `/p/${parts[1]}` });
      const sec = parts[2];
      const id = parts[3];
      const base = `/p/${parts[1]}`;
      if (sec === 'b' && id) {
        out.push({ label: 'Design', to: `${base}/design` });
        out.push({ label: (await db.blocks.get(id))?.name ?? 'Block' });
      } else if (sec === 'r' && id) {
        const r = await db.revisions.get(id);
        const b = r ? await db.blocks.get(r.blockId) : undefined;
        out.push({ label: 'Design', to: `${base}/design` });
        if (b) out.push({ label: b.name, to: `${base}/b/${b.id}` });
        out.push({ label: r?.label ?? 'Revision' });
      } else if (sec === 'n' && id) {
        const n = await db.notes.get(id);
        const b = n?.blockId ? await db.blocks.get(n.blockId) : undefined;
        out.push({ label: 'Design', to: `${base}/design` });
        if (b) out.push({ label: b.name, to: `${base}/b/${b.id}` });
        out.push({ label: n?.title || 'Note' });
      } else if (sec) {
        const names: Record<string, string> = { design: 'Design', specs: 'Specifications', issues: 'Issues', decisions: 'Decisions', reviews: 'Reviews', history: 'History' };
        out.push({ label: names[sec] ?? sec, to: id ? `${base}/${sec}` : undefined });
        if (id) {
          const t = sec === 'issues' ? await db.issues.get(id) : sec === 'decisions' ? await db.decisions.get(id) : sec === 'reviews' ? await db.reviews.get(id) : undefined;
          out.push({ label: (t as { title?: string } | undefined)?.title ?? '…' });
        }
      }
    } else if (parts[0] === 'failures') {
      out.push({ label: 'Failure Library', to: parts[1] ? '/failures' : undefined });
      if (parts[1]) out.push({ label: (await db.failures.get(parts[1]))?.title ?? '…' });
    } else if (parts[0] === 'tradeoffs') out.push({ label: 'Trade-off Studio' });
    else if (parts[0] === 'settings') out.push({ label: 'Settings & backup' });
    else out.push({ label: 'Portfolio' });
    return out;
  }, [loc.pathname]);
  return (
    <div className="crumbs ellipsis">
      {(data ?? []).map((c, i, a) => (
        <span key={i} className="row" style={{ gap: 6, minWidth: 0 }}>
          {i > 0 && <span className="sep">/</span>}
          {c.to && i < a.length - 1 ? (
            <a
              href={`#${c.to}`}
              onClick={(e) => {
                e.preventDefault();
                nav(c.to!);
              }}
            >
              {c.label}
            </a>
          ) : (
            <span className={i === a.length - 1 ? 'here ellipsis' : 'ellipsis'}>{c.label}</span>
          )}
        </span>
      ))}
    </div>
  );
}
