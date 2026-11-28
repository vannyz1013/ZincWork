/** Minimal line icons drawn for ZincWork (16×16 grid, stroke-based). */
const P: Record<string, string> = {
  portfolio: 'M2.5 4.5h11v8h-11zM5.5 4.5V3h5v1.5M2.5 8h11',
  design: 'M3 13V3h6l4 4v6zM9 3v4h4M5.5 9.5h5M5.5 11.5h3',
  tradeoff: 'M2.5 13.5h11M2.5 13.5v-11M5 10.5l2.5-3 2 1.5L13 4.5',
  failure: 'M8 2.5l6 10.5H2zM8 6.5v3M8 11.2v.1',
  review: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2zM5 6h6M5 8h4',
  settings: 'M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
  overview: 'M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z',
  spec: 'M3 3.5h10M3 8h10M3 12.5h10M5.5 2v3M10.5 6.5v3M7 11v3',
  issue: 'M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM8 5v3.5M8 10.8v.1',
  decision: 'M8 2v4M8 6L4 10v4M8 6l4 4v4',
  history: 'M2.5 8a5.5 5.5 0 105.5-5.5A5.6 5.6 0 003.5 5M3 2.5V5h2.5M8 5v3l2 1.5',
  block: 'M3 4.5h10v7H3zM1 6.5h2M1 9.5h2M13 6.5h2M13 9.5h2',
  revision: 'M5 3v10M5 13a1.5 1.5 0 100-.1M5 4.5a1.5 1.5 0 100-.1M11 6.5a1.5 1.5 0 100-.1M11 8c0 2-2 2.5-6 3',
  note: 'M3.5 2.5h9v11h-9zM5.5 5h5M5.5 7.5h5M5.5 10h3',
  calc: 'M3.5 2.5h9v11h-9zM5.5 4.5h5v2h-5zM5.5 9h.1M8 9h.1M10.5 9h.1M5.5 11.5h.1M8 11.5h.1M10.5 11.5h.1',
  assumption: 'M6 6a2 2 0 113 1.7c-.6.4-1 .8-1 1.6M8 11.3v.1M8 1.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13z',
  milestone: 'M3.5 14V2.5M3.5 3h8l-2 2.5 2 2.5h-8',
  link: 'M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 014 4l-1 1M9 11.5l-1 1a2.8 2.8 0 01-4-4l1-1',
  plus: 'M8 3v10M3 8h10',
  search: 'M7 2.5a4.5 4.5 0 100 9 4.5 4.5 0 000-9zM10.3 10.3l3.2 3.2',
  close: 'M4 4l8 8M12 4l-8 8',
  trash: 'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.7 9h5.6l.7-9',
  menu: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11',
  chevron: 'M6 3.5L10.5 8 6 12.5',
  check: 'M3 8.5l3 3 7-7',
  lock: 'M4 7.5h8v6H4zM5.5 7.5V5.5a2.5 2.5 0 015 0v2',
  attach: 'M10.5 5L6 9.5a1.4 1.4 0 002 2l5-5a2.8 2.8 0 00-4-4L4 7.5a4.2 4.2 0 006 6l3.5-3.5',
  download: 'M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10',
  upload: 'M8 10.5v-8M4.5 6L8 2.5 11.5 6M3 13.5h10',
  archive: 'M2 3h12v3H2zM3 6v7.5h10V6M6.5 8.5h3',
  compare: 'M5.5 2.5v11M10.5 2.5v11M2.5 5.5h3M10.5 10.5h3M2.5 10.5h3M10.5 5.5h3',
  arrowRight: 'M3 8h10M9 4l4 4-4 4',
  sun: 'M8 5a3 3 0 100 6 3 3 0 000-6zM8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1',
};

export type IconName = keyof typeof P;

export function Icon({ name, className = '' }: { name: IconName | string; className?: string }) {
  return (
    <svg className={`ico ${className}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d={P[name] ?? P.note} />
    </svg>
  );
}
