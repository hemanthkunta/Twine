import React, { useState, useEffect, useCallback } from 'react';
import { Smartphone, Laptop, X, ShieldCheck, RefreshCw, Link2, Trash2, AlertTriangle } from 'lucide-react';
import { ApiService } from '../services/api';

interface MultiDeviceLinkModalProps {
  onClose: () => void;
  onBack?: () => void;
  /** The device id this browser instance was given by the server. */
  currentDeviceId?: number;
}

interface LinkedDevice {
  deviceId: number;
  deviceName: string | null;
  publicKey: string;
  isRevoked: boolean;
  installId: string | null;
  createdAt: string;
  lastSeenAt: string | null;
}

/**
 * Linked devices of the signed-in account.
 *
 * A device is not linked by a pairing token — it is linked by signing in with
 * the same account from another installation. The server then allocates that
 * installation its own device id, and the installation publishes its own
 * Signal identity key and pre-key bundle. Private keys never leave a device,
 * so there is nothing to transfer and nothing to scan.
 */
export const MultiDeviceLinkModal: React.FC<MultiDeviceLinkModalProps> = ({
  onClose,
  onBack,
  currentDeviceId,
}) => {
  const [devices, setDevices] = useState<LinkedDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<number | null>(null);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await ApiService.listDevices();
      setDevices(result.devices ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The device list could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  const handleRevoke = async (deviceId: number) => {
    setRevokingId(deviceId);
    setError(null);
    try {
      await ApiService.revokeDevice(deviceId);
      await loadDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The device could not be revoked.');
    } finally {
      setRevokingId(null);
    }
  };

  const formatDate = (value: string | null) => {
    if (!value) return 'never';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return 'unknown';
    return parsed.toLocaleString();
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
    >
      <div className="w-full max-w-md glass-modal rounded-3xl overflow-hidden shadow-2xl border border-[rgba(255,255,255,0.12)]">
        {/* Header */}
        <div className="p-4 px-6 bg-theme-secondary border-b border-[rgba(255,255,255,0.06)] flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 rounded-xl bg-blue-500/15 border border-blue-500/30 text-blue-400">
              <Laptop className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Linked Devices</h3>
              <p className="text-[11px] text-theme-secondary">Multi-Device E2EE Key Management</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-theme-secondary hover:text-white hover:bg-theme-input"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          {/* How a device is actually linked */}
          <div className="p-3 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)] text-xs text-left space-y-1">
            <div className="flex items-center space-x-2 text-white font-medium">
              <ShieldCheck className="w-4 h-4 text-blue-400" />
              <span>How a device is linked</span>
            </div>
            <p className="text-[11px] text-theme-secondary leading-relaxed">
              Sign in with the same account on the other device. The server gives that
              installation its own device id and it publishes its own Signal identity key and
              pre-key bundle. Private keys never leave a device, so there is nothing to copy
              across and no code to scan.
            </p>
          </div>

          {/* The real device list */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-xs font-bold text-theme-secondary uppercase tracking-wider">
                Devices of this account
              </h4>
              <button
                onClick={loadDevices}
                disabled={loading}
                className="p-1.5 rounded-lg text-theme-secondary hover:text-white hover:bg-theme-input disabled:opacity-50"
                title="Reload the device list"
               aria-label="Reload the device list">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {loading ? (
              <div className="py-6 text-center text-xs text-theme-secondary">Loading devices…</div>
            ) : devices.length === 0 ? (
              <div className="py-6 text-center text-xs text-theme-secondary">
                No devices are registered for this account yet.
              </div>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {devices.map((device) => {
                  const isCurrent = device.deviceId === currentDeviceId;
                  return (
                    <div
                      key={device.deviceId}
                      className="p-3 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)] flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center space-x-3 min-w-0">
                        <div className="p-2 rounded-xl bg-theme-secondary text-blue-400 border border-[rgba(255,255,255,0.04)] flex-shrink-0">
                          <Smartphone className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white flex items-center space-x-1.5">
                            <span className="truncate">
                              {device.deviceName || 'Unnamed installation'}
                            </span>
                            {isCurrent && (
                              <span className="px-1.5 py-0.2 rounded border border-emerald-500/30 bg-emerald-500/15 text-emerald-400 text-[9px] font-mono">
                                THIS DEVICE
                              </span>
                            )}
                            {device.isRevoked && (
                              <span className="px-1.5 py-0.2 rounded border border-red-500/30 bg-red-500/15 text-red-300 text-[9px] font-mono">
                                REVOKED
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-theme-secondary mt-0.5">
                            Device #{device.deviceId} · last seen {formatDate(device.lastSeenAt)}
                          </div>
                        </div>
                      </div>

                      {!isCurrent && !device.isRevoked && (
                        <button
                          onClick={() => handleRevoke(device.deviceId)}
                          disabled={revokingId === device.deviceId}
                          className="px-2.5 py-1.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-300 text-[10px] font-semibold border border-red-500/25 flex items-center space-x-1 flex-shrink-0 disabled:opacity-50"
                          title="Revoke this device — it can no longer exchange messages"
                         aria-label="Revoke this device — it can no longer exchange messages">
                          <Trash2 className="w-3 h-3" />
                          <span>{revokingId === device.deviceId ? 'Revoking…' : 'Revoke'}</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {error && (
            <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-[11px] text-red-200 flex items-start space-x-2">
              <AlertTriangle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="p-3 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)] text-[11px] text-theme-secondary flex items-start space-x-2">
            <Link2 className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>
              A revoked device keeps its id but is refused by the server: it can no longer
              publish keys or open a message session. Re-linking that installation creates a
              new device.
            </span>
          </div>

          {onBack && (
            <button
              onClick={onBack}
              className="w-full py-2.5 bg-theme-elevated hover:bg-[#28384b] text-white font-semibold text-xs rounded-xl border border-theme"
            >
              Back to Settings
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
