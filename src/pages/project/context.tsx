import { Outlet, useOutletContext, useParams } from 'react-router-dom';
import { useMetrics, useProjectGraph, type ProjectGraph } from '../../ui/data';
import { Empty } from '../../ui/primitives';
import type { MetricDef } from '../../domain/types';

export interface ProjectCtx {
  g: ProjectGraph;
  metrics: Map<string, MetricDef>;
  metricList: MetricDef[];
}

export function ProjectLayout() {
  const { pid } = useParams();
  const g = useProjectGraph(pid);
  const { map, list } = useMetrics();
  if (g === undefined) return null;
  if (g === null)
    return (
      <div className="page">
        <Empty icon="portfolio" title="Project not found">
          It may have been deleted, or this link came from another browser. Data in ZincWork lives only on the device where it was entered.
        </Empty>
      </div>
    );
  return <Outlet context={{ g, metrics: map, metricList: list } satisfies ProjectCtx} />;
}

export function useProject(): ProjectCtx {
  return useOutletContext<ProjectCtx>();
}
