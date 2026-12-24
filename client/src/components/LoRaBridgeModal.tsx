import React, { useState } from 'react';
import { Radio, X, Cpu, AlertTriangle, ArrowLeft } from 'lucide-react';
import { meshService, LoRaConnectOutcome } from '../services/mesh';
import { LoRaDeviceConfig } from '../types/index';

interface LoRaBridgeModalProps {
  onClose: () => void;
  onBack?: () => void;
}

export const LoRaBridgeModal: React.FC<LoRaBridgeModalProps> = ({ onClose, onBack }) => {
  const [config, setConfig] = useState<LoRaDeviceConfig>(meshService.getLoRaConfig());
  const [isConnecting, setIsConnecting] = useState(false);
  const [outcome, setOutcome] = useState<LoRaConnectOutcome | null>(null);
  const [selectedFreq, setSelectedFreq] = useState(915.0);
  const [selectedBaud, setSelectedBaud] = useState(115200);

  const handleConnect = async () => {
    setIsConnecting(true);
    setOutcome(null);
    const result = await meshService.connectLoRaSerial();
    setOutcome(result);
    setConfig(meshService.getLoRaConfig());
    setIsConnecting(false);
  };

  const handleDisconnect = () => {
    meshService.disconnectLoRa();
    setConfig(meshService.getLoRaConfig());
    setOutcome(null);
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
    >
      <div className="w-full max-w-lg glass-modal rounded-3xl max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain shadow-2xl border border-[rgba(255,255,255,0.12)]">
        {/* Header */}
        <div className="p-4 px-6 bg-[#17212b] border-b border-[rgba(255,255,255,0.06)] flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            {onBack && (
              <button
                onClick={onBack}
                className="p-1.5 rounded-lg text-[#7f91a4] hover:text-white hover:bg-[#242f3d] mr-1"
                title="Back to Mesh Radar"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400">
              <Radio className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Meshtastic LoRa Radio Bridge</h3>
              <p className="text-[11px] text-[#7f91a4]">Long-Range 915/868 MHz Off-Grid Hardware Serial</p>
            </div>
          </div>

          <button type="button" aria-label="Close"
            onClick={onClose}
            className="min-w-9 min-h-9 grid place-items-center shrink-0 rounded-lg text-[#7f91a4] hover:text-white hover:bg-[#242f3d]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          {/* The honest state of the feature */}
          <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-start space-x-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-amber-300">Experimental demo — no radio protocol</div>
              <div className="text-amber-200/80 mt-0.5">
                Web Serial can open a real serial port, and the button below does exactly
                that. Twine does not yet speak the Meshtastic packet protocol, so no message
                is exchanged through the port and no range figure can be claimed.
              </div>
            </div>
          </div>

          {/* Hardware Connection Card */}
          <div className="p-4 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <div className="p-2.5 rounded-xl bg-[#17212b] text-[#3fc5f0] border border-[rgba(255,255,255,0.04)]">
                <Cpu className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <div className="text-xs font-bold text-white">
                  {config.isConnected ? config.portName : 'No LoRa Radio Connected'}
                </div>
                <div className="text-[10px] text-[#7f91a4]">
                  {config.isConnected
                    ? 'Serial port open — no Meshtastic protocol on it yet'
                    : 'Plug in Heltec V3, T-Beam, or RAK LoRa board'}
                </div>
              </div>
            </div>

            {config.isConnected ? (
              <button
                onClick={handleDisconnect}
                className="px-3 py-1.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-semibold border border-red-500/30"
              >
                Disconnect
              </button>
            ) : (
              <button
                onClick={handleConnect}
                disabled={isConnecting}
                className="px-4 py-2 bg-gradient-to-r from-amber-500 to-orange-500 hover:opacity-95 text-white font-bold text-xs rounded-xl shadow-lg shadow-amber-500/20 transition-all active:scale-95"
              >
                {isConnecting ? 'Opening port...' : 'Open serial port'}
              </button>
            )}
          </div>

          {/* What the pairing really did */}
          {outcome && (
            <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] text-[11px] text-[#7f91a4]">
              {outcome.status === 'port-open' && (
                <span>
                  The serial port is open. Twine cannot send or receive Meshtastic packets
                  over it yet.
                </span>
              )}
              {outcome.status === 'unsupported' && <span>{outcome.reason}</span>}
              {outcome.status === 'cancelled' && (
                <span>No port was selected ({outcome.reason}).</span>
              )}
            </div>
          )}

          {/* Configuration Parameters */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#7f91a4] mb-1">
                Frequency Band
              </label>
              <select
                value={selectedFreq}
                onChange={(e) => setSelectedFreq(parseFloat(e.target.value))}
                className="w-full px-3 py-2 bg-[#0f1822] border border-[rgba(255,255,255,0.08)] rounded-xl text-white text-xs focus:border-[#2f88ff]"
              >
                <option value={915.0}>915.0 MHz (US / Americas)</option>
                <option value={868.0}>868.0 MHz (Europe / UK)</option>
                <option value={433.0}>433.0 MHz (Asia / Global)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#7f91a4] mb-1">
                UART Baud Rate
              </label>
              <select
                value={selectedBaud}
                onChange={(e) => setSelectedBaud(parseInt(e.target.value))}
                className="w-full px-3 py-2 bg-[#0f1822] border border-[rgba(255,255,255,0.08)] rounded-xl text-white text-xs focus:border-[#2f88ff]"
              >
                <option value={115200}>115200 bps (Standard)</option>
                <option value={921600}>921600 bps (High Speed)</option>
                <option value={9600}>9600 bps (Legacy)</option>
              </select>
            </div>
          </div>

          {/* Modem Preset Info */}
          <div className="p-3.5 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[#7f91a4]">Modem Preset:</span>
              <span className="font-semibold text-[#3fc5f0]">LongFast (Primary)</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#7f91a4]">Range:</span>
              <span className="font-semibold text-[#7f91a4]">Not measurable — no protocol</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#7f91a4]">E2EE over LoRa:</span>
              <span className="font-semibold text-[#7f91a4]">Not implemented</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
