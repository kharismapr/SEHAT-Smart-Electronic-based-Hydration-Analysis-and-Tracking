import React, { useMemo } from 'react';
import { Activity, Radio, Play } from 'lucide-react';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine
} from 'recharts';
import { useSensorSignals } from '../../hooks/useSensorSignals';
import { toSignalChartData } from '../../utils/signalData';

function SignalChart({ title, subtitle, dataKey, color, unit, data, mode, isTrend }) {
  const hasValues = data.some(point => point[dataKey] !== null);
  const domain = mode === 'live' ? [-15, 0] : [0, 30];
  const end = data.at(-1)?.seconds ?? 0;
  return (
    <div className="min-w-0 rounded-lg border border-[#83c4e2]/30 bg-[#f8fbfd] px-3 pt-2.5 pb-1.5">
      <div className="mb-1 flex items-start justify-between gap-3">
        <div>
          <h4 className="text-xs font-bold text-[#054867]" title={subtitle}>{title}</h4>
        </div>
        <span className="text-[10px] font-bold tracking-wide text-[#1081b7]">{unit}</span>
      </div>
      <div className="relative h-24 w-full" role="img" aria-label={`${title} versus time in seconds${hasValues ? '' : ', waiting for valid samples'}`}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 12, right: 10, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#e0edf4" strokeDasharray="3 3" vertical={false} />
            <XAxis type="number" dataKey="seconds" domain={domain} allowDataOverflow
              ticks={mode === 'live' ? [-15, -10, -5, 0] : [0, 10, 20, 30]}
              tickFormatter={value => `${value}s`} fontSize={10} stroke="#1081b7"
              axisLine={false} tickLine={false} />
            <YAxis domain={['auto', 'auto']} width={52} fontSize={10} stroke="#1081b7"
              tickCount={3} axisLine={false} tickLine={false}
              tickFormatter={value => dataKey === 'ir' ? `${(value / 1000).toFixed(1)}k` : Number(value.toFixed(2))} />
            <Tooltip filterNull
              labelFormatter={value => `${Number(value).toFixed(2)} s`}
              formatter={value => [dataKey === 'ir' ? Math.round(value).toLocaleString() : Number(value).toFixed(4), unit]}
              contentStyle={{ fontSize: 11, borderRadius: 10, borderColor: '#83c4e2' }} />
            {mode !== 'live' && hasValues && (
              <ReferenceLine x={0} stroke="#059669" strokeDasharray="4 4" label={{ value: 'Start', position: 'insideTopRight', fontSize: 10, fill: '#059669' }} />
            )}
            {mode === 'frozen' && hasValues && end > 0 && (
              <ReferenceLine x={end} stroke="#1081b7" strokeDasharray="4 4" label={{ value: 'End', position: 'insideTopLeft', fontSize: 10, fill: '#1081b7' }} />
            )}
            <Line type="linear" dataKey={dataKey} stroke={color} strokeWidth={1.6}
              dot={isTrend ? { r: 1.8, strokeWidth: 0 } : false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls={false} />
          </LineChart>
        </ResponsiveContainer>
        {!hasValues && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-8 text-center">
            <p className="rounded-lg bg-[#f8fbfd]/95 px-3 py-2 text-xs text-[#054867]/60">
              {data.length === 0 ? 'Waiting for sensor samples' : dataKey === 'ir'
                ? 'Place your finger on the PPG sensor' : 'Calibrate GSR and attach the electrodes'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export function SensorSignalPanel({ measurementPhase }) {
  const { samples, mode, isLive, samplePeriodMs, resumeLive } = useSensorSignals(measurementPhase);
  const isTrend = samplePeriodMs === 250;
  const data = useMemo(() => toSignalChartData(samples, mode, samplePeriodMs), [samples, mode, samplePeriodMs]);
  const status = mode === 'frozen' ? (samples.length ? 'Session captured' : 'No session samples') : !isLive ? 'Waiting for device' : mode === 'recording' ? 'Recording session' : 'Live · last 15 seconds';
  return (
    <section className="space-y-3 rounded-2xl border border-[#83c4e2]/40 bg-white p-3 shadow-xs" aria-labelledby="sensor-signal-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 id="sensor-signal-heading" className="flex items-center gap-2 text-sm font-bold text-[#054867]">
            <Activity className="h-4 w-4 text-[#1081b7]" /> Sensor Signals
          </h3>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#83c4e2]/50 bg-[#f0f7fb] px-3 py-1 text-[11px] font-semibold text-[#054867]" role="status">
            <Radio className={`h-3 w-3 ${isLive && mode !== 'frozen' ? 'text-emerald-600' : 'text-[#054867]/40'}`} />
            {status}
          </span>
          {mode === 'frozen' && (
            <button type="button" onClick={resumeLive} className="inline-flex items-center gap-1 rounded-lg border border-[#83c4e2] px-2.5 py-1 text-xs font-semibold text-[#1081b7] hover:bg-[#f0f7fb] cursor-pointer">
              <Play className="h-3 w-3" /> Live view
            </button>
          )}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 @min-[560px]:grid-cols-2">
        <SignalChart title={isTrend ? 'PPG · IR trend' : 'PPG · Infrared'} subtitle={isTrend ? 'Actual IR readings from live serial messages' : 'Pulse waveform · raw IR intensity'} dataKey="ir" color="#054867" unit="counts" data={data} mode={mode} isTrend={isTrend} />
        <SignalChart title="GSR · Conductance" subtitle="Skin conductance · calibrated readings" dataKey="gsr" color="#1081b7" unit="µS" data={data} mode={mode} isTrend={isTrend} />
      </div>
      <p className="text-[11px] text-[#054867]/55">
        {mode === 'frozen' ? (samples.length ? 'Session trace paused. ' : 'No samples received for this session. Check the device connection. ') : 'Live sensor monitoring. '}
        {samples.length > 0 && (isTrend ? 'Live serial trend (~4 Hz), timed on receipt; detailed PPG requires the 50 Hz SIG stream. ' : 'Raw SIG stream (50 Hz). ')}
        Missing or invalid readings appear as gaps.
      </p>
    </section>
  );
}
