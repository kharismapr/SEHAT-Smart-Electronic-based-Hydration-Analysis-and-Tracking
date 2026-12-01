import React, { useId } from 'react';
import { Clock3 } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export function SensorTrendChart({ data, dataKey, label, unit, mode }) {
  const gradientId = `sensor-${useId().replace(/:/g, '')}`;
  const hasValues = data.some(point => point[dataKey] !== null);
  const formatValue = value => Number(value.toFixed(dataKey === 'gsr' ? 2 : 1));
  const domain = ([min, max]) => {
    const padding = Math.max((max - min) * 0.25, dataKey === 'gsr' ? 0.2 : 2);
    return [Math.max(0, min - padding), dataKey === 'spo2' ? Math.min(100, max + padding) : max + padding];
  };

  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-center justify-between text-[10px] font-semibold text-[#054867]/65">
        <span>{label}</span>
        <span>{unit}</span>
      </div>
      <div className="relative h-28 lg:h-24 min-w-0" role="img" aria-label={`${label} over 30 seconds${hasValues ? '' : ', waiting for valid sensor readings'}`}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <AreaChart data={data} margin={{ top: 4, right: 10, left: -15, bottom: 0 }}>
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#0eabb0" stopOpacity={0.25} />
                <stop offset="100%" stopColor="#0eabb0" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="#e5eff4" />
            <XAxis type="number" dataKey="seconds" domain={[0, 30]} ticks={[0, 5, 10, 15, 20, 25, 30]}
              allowDataOverflow tickFormatter={value => `${value}s`} fontSize={10} stroke="#638396" tickLine={false} axisLine={{ stroke: '#bad3df' }} minTickGap={8} />
            <YAxis type="number" domain={hasValues ? domain : [0, dataKey === 'gsr' ? 20 : 100]} width={54} tickCount={3}
              tickFormatter={formatValue} fontSize={10} stroke="#638396" tickLine={false} axisLine={{ stroke: '#bad3df' }} />
            <Tooltip filterNull labelFormatter={value => `${Number(value).toFixed(1)} s`}
              formatter={value => [`${Number(value).toFixed(dataKey === 'gsr' ? 2 : 1)} ${unit}`, label]}
              contentStyle={{ borderRadius: 12, borderColor: '#c5e2ef', fontSize: 11 }} />
            <Area type="linear" dataKey={dataKey} stroke="#09a5ad" strokeWidth={2}
              fill={`url(#${gradientId})`} dot={false} activeDot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
        {!hasValues && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center pl-8 pb-5">
            <span className="rounded-lg bg-white/95 px-3 py-2 text-center text-[11px] text-[#054867]/60">
              Waiting for valid sensor readings
            </span>
          </div>
        )}
      </div>
      <span className="inline-flex items-center gap-1 rounded-full border border-[#83c4e2]/30 bg-[#f5fbfe] px-2 py-0.5 text-[10px] font-medium text-[#49758c]">
        <Clock3 className="h-3 w-3" />
        {mode === 'recording' ? 'Recording · 30 s' : mode === 'frozen' ? 'Captured session · up to 30 s' : 'Live · last 30 s'}
      </span>
    </div>
  );
}
