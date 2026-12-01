import React, { useState } from 'react';
import { useSehatTelemetry } from './hooks/useSehatTelemetry';
import { VitalStatusBanner } from './components/telemetry/VitalStatusBanner';
import { SensorGrid } from './components/telemetry/SensorGrid';
import { MeasurementTrigger } from './components/telemetry/MeasurementTrigger';
import { SerialMonitorDrawer } from './components/telemetry/SerialMonitorDrawer';
import { HistoryTable } from './components/history/HistoryTable';
import { HistoryService } from './services/historyService';
import { exportToCSVString } from './utils/calculations';
import { Radio, Terminal, Play, Square } from 'lucide-react';

/**
 * SEHAT Single-Page All-in-One Dashboard
 * Palette: #054867 (Deep Ocean), #1081b7 (Vibrant Azure), #83c4e2 (Soft Sky), White
 */
export default function App() {
  const {
    rawSensors,
    sensorTrends,
    trendMode,
    trendStart,
    isConnected,
    bridgeRunning,
    latestResult,
    history,
    isMeasuring,
    isInferring,
    measurementProgress,
    secondsRemaining,
    patientName,
    setPatientName,
    handleStart,
    handleCalibrate,
    handleFlush,
    handleReset,
    clearHistory,
    deleteMeasurement
  } = useSehatTelemetry();

  const [isMonitorOpen, setIsMonitorOpen] = useState(false);
  const [selectedPort, setSelectedPort] = useState('');
  const [isTogglingBridge, setIsTogglingBridge] = useState(false);

  const connectionStatus = isConnected ? 'Connected' : 'Disconnected';

  const handleStartBridge = async () => {
    setIsTogglingBridge(true);
    await HistoryService.startSerialBridge(selectedPort);
    setIsTogglingBridge(false);
  };

  const handleStopBridge = async () => {
    setIsTogglingBridge(true);
    await HistoryService.stopSerialBridge();
    setIsTogglingBridge(false);
  };

  // Export local history to CSV
  const handleExportCSV = () => {
    const csvContent = exportToCSVString(history);
    if (!csvContent) return;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `SEHAT_measurements_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const displayHours = latestResult ? latestResult.hoursSinceHydration : null;
  const currentSensorDisplay = (isMeasuring || isConnected) ? rawSensors : (latestResult || rawSensors);

  return (
    <div className="h-screen overflow-hidden bg-[#f4f8fa] text-[#054867] flex flex-col antialiased">
      {/* 1. Sleek Top Navigation Bar */}
      <header
        className="w-full shrink-0 text-white shadow-md z-50 px-4 lg:px-6 py-3 flex items-center justify-between border-b border-[#83c4e2]/30"
        style={{
          background: 'linear-gradient(90deg, #054867 0%, #1081b7 100%)'
        }}
      >
        <div className="flex items-center gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <h1 className="text-xl lg:text-2xl font-black tracking-tight text-white font-sans">
                SEHAT
              </h1>
              <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-white/15 border border-white/25 text-[#83c4e2]">
                Dashboard
              </span>
            </div>
            <p className="text-[11px] text-[#83c4e2] font-medium tracking-wide">
              Smart Electronic-based Hydration Analysis & Tracking
            </p>
          </div>
        </div>

        {/* Live Hardware Telemetry Status & Serial Bridge Controls */}
        <div className="flex items-center gap-2 sm:gap-2.5">
          {/* Direct Run / Stop Serial Bridge Button */}
          {bridgeRunning ? (
            <button
              type="button"
              onClick={handleStopBridge}
              disabled={isTogglingBridge}
              title="Stop Serial Bridge background process"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-500/25 hover:bg-rose-500/40 border border-rose-300/40 text-rose-100 transition-colors cursor-pointer"
            >
              <Square className="w-3 h-3 fill-rose-200" />
              <span className="hidden md:inline">Stop Bridge</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStartBridge}
              disabled={isTogglingBridge}
              title="Launch serial_bridge.py without opening CLI"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-500/25 hover:bg-emerald-500/40 border border-emerald-300/40 text-emerald-100 transition-colors cursor-pointer"
            >
              <Play className="w-3 h-3 fill-emerald-200" />
              <span className="hidden md:inline">Run Bridge</span>
            </button>
          )}

          {/* Serial Monitor Drawer Toggle Button */}
          <button
            type="button"
            onClick={() => setIsMonitorOpen((prev) => !prev)}
            aria-expanded={isMonitorOpen}
            aria-controls="serial-monitor-panel"
            title="Toggle CLI Serial Monitor & Troubleshooter"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
              isMonitorOpen
                ? 'bg-white/25 border-white/40 text-white'
                : 'bg-white/10 hover:bg-white/20 border-white/20 text-white'
            }`}
          >
            <Terminal className="w-3.5 h-3.5 text-[#83c4e2]" />
            <span className="hidden sm:inline">Serial Monitor</span>
          </button>

          {/* Connection Status Pill */}
          <div
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border backdrop-blur-md shadow-xs ${
              isConnected
                ? 'bg-white/10 border-white/20 text-white'
                : 'bg-rose-500/20 border-rose-300/40 text-rose-100'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isConnected
                  ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]'
                  : 'bg-rose-400 shadow-[0_0_8px_#fb7185]'
              }`}
            />
            <span className="hidden sm:inline">{connectionStatus}</span>
            <Radio
              className={`w-3.5 h-3.5 ${
                isConnected ? 'text-[#83c4e2]' : 'text-rose-300 opacity-70'
              }`}
            />
          </div>
        </div>
      </header>

      {/* 2. Split Workspace: Main Dashboard + Docked Serial Monitor Sidebar */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Scrollable Main Column (shrinks cleanly when sidebar is open) */}
        <div className="flex-1 min-w-0 overflow-y-auto flex flex-col">
          <main className="flex-1 max-w-6xl w-full mx-auto p-3 sm:p-4 space-y-3">
            
            {/* Sampling Trigger Protocol */}
            <section>
              <MeasurementTrigger
                isMeasuring={isMeasuring}
                isInferring={isInferring}
                measurementProgress={measurementProgress}
                secondsRemaining={secondsRemaining}
                patientName={patientName}
                onPatientNameChange={setPatientName}
                onStart={handleStart}
                onCalibrate={handleCalibrate}
                onFlush={handleFlush}
                onReset={handleReset}
              />
            </section>

            {/* Prediction Target & Classification Status Banner */}
            <section className="space-y-2">
              <VitalStatusBanner
                hoursSinceHydration={displayHours}
                isMeasuring={isMeasuring}
                isInferring={isInferring}
              />
            </section>

            {/* Multisensor Data Stream Grid */}
            <section className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#054867]/60">
                Multisensor Live Streams
              </h3>
              <SensorGrid
                reading={currentSensorDisplay}
                isLive={isMeasuring}
                trends={sensorTrends}
                trendMode={trendMode}
                trendStart={trendStart}
              />
            </section>

            {/* Specimen History Table directly below */}
            <section>
              <HistoryTable
                history={history}
                onClear={clearHistory}
                onExport={handleExportCSV}
                onDelete={deleteMeasurement}
              />
            </section>

          </main>

          {/* 3. Subtle Footer */}
          <footer className="border-t border-[#83c4e2]/30 px-3 py-2 text-center text-xs text-[#054867]/60 bg-white/60">
            SEHAT System • Edge Biosignal Intelligence & Hydration Ingestion Pipeline
          </footer>
        </div>

        {/* Docked CLI Serial Monitor Sidebar (sits beside main content, no backdrop blur) */}
        <SerialMonitorDrawer
          isOpen={isMonitorOpen}
          onClose={() => setIsMonitorOpen(false)}
          isConnected={isConnected}
          bridgeRunning={bridgeRunning}
          selectedPort={selectedPort}
          onSelectPort={setSelectedPort}
          onStartBridge={handleStartBridge}
          onStopBridge={handleStopBridge}
        />
      </div>
    </div>
  );
}
