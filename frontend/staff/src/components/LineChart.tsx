/** Responsive SVG line chart used for the two completed-week trends. */
import { useId } from 'react';
import type { LinePoint } from '../lib/derive';
import { lineGeometry } from '../lib/derive';
import { useMediaQuery } from '../lib/useMediaQuery';

interface LineChartProps {
  title: string;
  description: string;
  series: LinePoint[];
}

export function LineChart({ title, description, series }: LineChartProps) {
  const compact = useMediaQuery('(max-width: 640px)');
  const uid = useId().replace(/[:]/g, '');
  const width = compact ? 330 : 480;
  const height = compact ? 208 : 204;
  const geometry = lineGeometry(
    series.map((point) => point.value),
    { width, height, compact },
  );
  const { plot } = geometry;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-labelledby={`${uid}-title ${uid}-desc`}
      preserveAspectRatio="xMidYMid meet"
      className="chart"
    >
      <title id={`${uid}-title`}>{title}</title>
      <desc id={`${uid}-desc`}>{description}</desc>

      <g className="chart-grid">
        {geometry.yTicks
          .filter((tick) => tick.value > 0)
          .map((tick) => (
            <line key={tick.value} x1={plot.left} y1={tick.y} x2={plot.right} y2={tick.y} />
          ))}
      </g>
      <line className="chart-axis" x1={plot.left} y1={plot.bottom} x2={plot.right} y2={plot.bottom} />
      <g className="chart-tick">
        {geometry.xTicks.map((tick) => (
          <line key={tick.x} x1={tick.x} y1={plot.bottom} x2={tick.x} y2={plot.bottom + 6} />
        ))}
      </g>

      <path className="chart-solid" d={geometry.path} />
      {geometry.points.map((point) => (
        <circle key={point.index} className="chart-dot" cx={point.x} cy={point.y} r={4} />
      ))}

      <g>
        {geometry.yTicks.map((tick) => (
          <text
            key={tick.value}
            x={plot.left - 6}
            y={tick.y + 4}
            textAnchor="end"
            fontSize={compact ? 12 : 10}
            fill="var(--ink-3)"
          >
            {tick.value}
          </text>
        ))}
      </g>
      <g>
        {geometry.points.map((point) => (
          <text
            key={point.index}
            className="chart-value"
            x={point.x}
            y={point.y - (compact ? 10 : 12)}
            textAnchor="middle"
            fontSize={compact ? 13 : 11.5}
            fontWeight={600}
            fill="var(--ink)"
          >
            {point.value}
          </text>
        ))}
      </g>
      <g>
        {geometry.xTicks.map((tick, index) => (
          <g key={tick.x}>
            <text
              x={tick.x}
              y={plot.bottom + (compact ? 22 : 22)}
              textAnchor="middle"
              fontSize={compact ? 12 : 10}
              fill="var(--ink-3)"
            >
              {tick.weekLabel}
            </text>
            <text
              x={tick.x}
              y={plot.bottom + (compact ? 36 : 35)}
              textAnchor="middle"
              fontSize={compact ? 11 : 9.5}
              fill="var(--ink-3)"
            >
              {series[index]?.dateLabel}
            </text>
          </g>
        ))}
      </g>
    </svg>
  );
}
