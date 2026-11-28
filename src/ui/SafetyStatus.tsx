/**
 * Sidebar footer status: which environment this is, how old the last backup is, and
 * whether storage is persistent. Quiet when everything is fine; amber/red otherwise.
 */
import { Link } from 'react-router-dom';
import { currentEnv } from './env';
import { backupAgeText, useDataSafety } from './safety';

export function SafetyStatus() {
  const env = currentEnv();
  const s = useDataSafety();
  const tone = !s?.hasData ? '' : s.backup.state === 'overdue' ? 'fail' : s.backup.state === 'none' || s.backup.state === 'due' ? 'marginal' : '';
  return (
    <div className="safety">
      {env.env !== 'real' && (
        <div className={`env-badge env-${env.env}`} title={env.detail} role="note">
          {env.label}
          <span className="env-sub">{env.detail}</span>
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
