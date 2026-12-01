import React, { useMemo } from 'react';
import { Heart, Activity, Droplets } from 'lucide-react';
import { SensorMetricCard } from './SensorMetricCard';
import { SensorTrendChart } from '../charts/SensorTrendChart';
import { toSensorTrendData } from '../../utils/sensorTrends';

/**
 * SensorGrid Component
 * Palette: #054867, #1081b7, #83c4e2, white
 */
export const SensorGrid = ({ reading, isLive = false, trends = [], trendMode = 'live', trendStart = null }) => {
  const { bpm = null, spo2 = null, spo2Valid = false, gsr = null } = reading || {};
  const data = useMemo(() => toSensorTrendData(trends, trendStart), [trends, trendStart]);
  const filteredGsr = data.at(-1)?.gsr ?? null;
  const displayedGsr = filteredGsr !== null ? Number(filteredGsr.toFixed(2)) : trends.length ? null : gsr;
  const displayedBpm = trends.length ? data.at(-1)?.bpm : bpm;
  const displayedSpo2 = trends.length ? data.at(-1)?.spo2 : spo2Valid ? spo2 : null;

  return (
    <div className="@container space-y-1.5">
      {isLive && (
        <div className="flex items-center gap-2 text-[11px] font-bold text-[#1081b7]">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#83c4e2] opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-[#1081b7]"></span>
          </span>
          Live Biosignal Stream (Active Sampling)
        </div>
      )}

      <div className="grid grid-cols-1 @min-[480px]:grid-cols-2 @min-[720px]:grid-cols-3 gap-3">
        {/* PPG (Heart Rate) */}
        <SensorMetricCard
          label="Heartbeat (PPG)"
          value={displayedBpm}
          unit="BPM"
          icon={Heart}
        >
          <SensorTrendChart data={data} dataKey="bpm" label="HR trend" unit="BPM" mode={trendMode} />
        </SensorMetricCard>

        {/* Blood oxygen saturation from MAX30102 red/IR channels */}
        <SensorMetricCard
          label="Oxygen Saturation (SpO₂)"
          value={displayedSpo2}
          unit="%"
          icon={Activity}
        >
          <SensorTrendChart data={data} dataKey="spo2" label="Oxygen saturation" unit="%" mode={trendMode} />
        </SensorMetricCard>

        {/* GSR (Galvanic Skin Response) */}
        <SensorMetricCard
          label="Skin Conductance"
          value={displayedGsr}
          unit="μS"
          icon={Droplets}
        >
          <SensorTrendChart data={data} dataKey="gsr" label="Filtered GSR" unit="µS" mode={trendMode} />
        </SensorMetricCard>
      </div>
    </div>
  );
};
