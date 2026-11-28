/**
 * Sidebar footer status: which environment this is, how old the last backup is, and
 * whether storage is persistent. Quiet when everything is fine; amber/red otherwise.
 */
import { Link } from 'react-router-dom';
import { currentEnv } from './env';
import { backupAgeText, useDataSafety } from './safety';

export function SafetyStatus() {
  const env = currentEnv();
  // Presentation only: an 'other' origin served over HTTPS (the hosted GitHub Pages build) is an
  // intentional, independent workspace — shown as information, not as an error. Classification is unchanged.
  const hosted = env.env === 'other' && env.origin.startsWith('https://');
  const s = useDataSafety();
  const tone = !s?.hasData ? '' : s.backup.state === 'overdue' ? 'fail' : s.backup.state === 'none' || s.backup.state === 'due' ? 'marginal' : '';
  return (
    <div className="safety">
      {env.env !== 'real' && (
        <div className={`env-badge env-${hosted ? 'hosted' : env.env}`} title={hosted ? 'This is an independent workspace hosted on GitHub Pages. Its data is stored separately from your local real-data environment (localhost:5199) and is not synchronized. Use Backup and Restore to move data between environments.' : env.detail} role="note">
          {hosted ? 'Independent workspace' : env.label}
          <span className="env-sub">{hosted ? 'Stored separately from localhost:5199. Not synced.' : env.detail}</span>
        </div>
      )}
      {s?.hasData && (
        <Link to="/settings" className={`safety-line ${tone}`} title="Backups are made in Settings → Download backup">
          <span>{backupAgeText(s.backup)}</span>
          {s.persist === 'not-persistent' && <span className="marginal-text"> · storage not persistent</span>}
        </Link>
      )}
    </div>
  );
}
