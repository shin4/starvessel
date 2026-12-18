import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Cpu, KeyRound, ShieldAlert, Trash2, X } from 'lucide-react';
import type { CoreClient, KeychainStatus, PeerInfo } from '../core/client';
import { useDialogLightDismiss } from '../hooks/useDialogLightDismiss';
import type { ThemePreference } from '../hooks/useTheme';

export interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  client: CoreClient;
  themePreference: ThemePreference;
  onSetTheme: (pref: ThemePreference) => void;
  onNotify: (msg: string) => void;
}

interface ProviderPreset {
  id: string;
  label: string;
  defaultHost: string;
  wireLabel: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', defaultHost: 'api.deepseek.com', wireLabel: 'openai_chat' },
  { id: 'anthropic', label: 'Anthropic Claude', defaultHost: 'api.anthropic.com', wireLabel: 'anthropic_messages' },
  { id: 'openai', label: 'OpenAI', defaultHost: 'api.openai.com', wireLabel: 'openai_responses' },
  { id: 'google', label: 'Google Gemini', defaultHost: 'generativelanguage.googleapis.com', wireLabel: 'google_genai' },
  { id: 'local-magpie', label: '本地 / 局域网 Magpie 网关', defaultHost: '127.0.0.1:3425', wireLabel: 'openai_chat / anthropic' },
];

/**
 * Validates `allowedHost` matching Rust `host_keychain_set` (host or host:port, no scheme/path/userinfo).
 */
export function isValidAllowedHost(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\s/?#@]/.test(trimmed) || trimmed.includes('://')) {
    return false;
  }
  try {
    const parsed = new URL(`https://${trimmed}`);
    return parsed.hostname.length > 0 && parsed.pathname === '/' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/**
 * Compact native <dialog> Settings panel (`⌘,` / LeftRail gear):
 * - Manages BYOK API keys strictly via `host.keychain.status/set/delete` (ZERO `keychain.get()`).
 * - Enforces `allowedHost` binding per Blueprint §2.3 (#1) and clears plaintext input immediately on save.
 * - Surfaces Direction-B external peers (`listPeers`) and honest dual-OS keychain security disclosure.
 */
export function SettingsDialog({
  open,
  onClose,
  client,
  themePreference,
  onSetTheme,
  onNotify,
}: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useDialogLightDismiss(dialogRef);

  const [selectedProvider, setSelectedProvider] = useState<string>(PROVIDER_PRESETS[0].id);
  const [statuses, setStatuses] = useState<Record<string, KeychainStatus>>({});
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [allowedHostInput, setAllowedHostInput] = useState(PROVIDER_PRESETS[0].defaultHost);
  const [hostError, setHostError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const refreshData = useCallback(async () => {
    const [statusEntries, peerList] = await Promise.all([
      Promise.all(
        PROVIDER_PRESETS.map(async (p) => {
          try {
            const st = await client.host.keychain.status(p.id);
            return [p.id, st] as const;
          } catch {
            return [p.id, { configured: false }] as const;
          }
        }),
      ),
      client.listPeers().catch(() => [] as PeerInfo[]),
    ]);
    setStatuses(Object.fromEntries(statusEntries));
    setPeers(peerList);
  }, [client]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setApiKeyInput('');
      setHostError(null);
      dialog.showModal();
      void refreshData();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, refreshData]);

  const handleSelectProvider = (providerId: string) => {
    setSelectedProvider(providerId);
    const preset = PROVIDER_PRESETS.find((p) => p.id === providerId);
    setAllowedHostInput(preset?.defaultHost ?? '');
    setApiKeyInput('');
    setHostError(null);
  };

  const handleSaveKey = async (e: FormEvent) => {
    e.preventDefault();
    const key = apiKeyInput.trim();
    const host = allowedHostInput.trim();
    if (!key) return;
    if (!isValidAllowedHost(host)) {
      setHostError('请输入合法的授权主机名（如 api.deepseek.com 或 127.0.0.1:3425，勿带 https:// 或路径）');
      return;
    }
    setHostError(null);
    setSaving(true);
    try {
      await client.host.keychain.set(selectedProvider, key, host);
      setApiKeyInput(''); // Immediately clear plaintext from React memory
      const updated = await client.host.keychain.status(selectedProvider);
      setStatuses((prev) => ({ ...prev, [selectedProvider]: updated }));
      onNotify(`已写入系统钥匙串并绑定 Host: ${host}（明文永不回传前端）`);
    } catch (err: unknown) {
      setHostError(err instanceof Error ? err.message : '写入钥匙串失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteKey = async (providerId: string) => {
    await client.host.keychain.delete(providerId);
    setStatuses((prev) => ({ ...prev, [providerId]: { configured: false } }));
    onNotify(`已从系统钥匙串移除 ${providerId} 凭据`);
  };

  const activePreset = PROVIDER_PRESETS.find((p) => p.id === selectedProvider) ?? PROVIDER_PRESETS[0];
  const activeStatus = statuses[selectedProvider];
  const hasForbiddenGet = 'get' in client.host.keychain;

  return (
    <dialog
      ref={dialogRef}
      data-testid="settings-dialog"
      className="sv-dialog"
      style={{ maxInlineSize: 'min(640px, 94vw)', marginBlockStart: '8vh' }}
      aria-labelledby="sv-settings-title"
      closedby="any"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        setApiKeyInput('');
        onClose();
      }}
    >
      <div
        className="px-4 py-3 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div className="flex items-center gap-2">
          <KeyRound size={15} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
          <h1 id="sv-settings-title" className="m-0 text-sm" style={{ fontWeight: 600 }}>
            工作台设置 · BYOK 钥匙串与协同引擎
          </h1>
        </div>
        <button type="button" className="sv-btn sv-btn-ghost" aria-label="关闭设置" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="p-4 space-y-5 max-h-[72vh] sv-scroll">
        {/* Section 1: BYOK Keychain (status / set / delete ONLY — zero get()) */}
        <section className="space-y-3" aria-label="BYOK API Key 管理">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 text-xs" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              1. BYOK 模型凭据（绑定目标 Host）
            </h2>
            <span className="sv-mono text-[11px]" style={{ color: hasForbiddenGet ? 'var(--sv-danger)' : 'var(--sv-ok)' }}>
              {hasForbiddenGet ? '警告：检测到 keychain.get' : '✓ 仅 status / set / delete（零明文回读）'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {PROVIDER_PRESETS.map((preset) => {
              const st = statuses[preset.id];
              const isSelected = preset.id === selectedProvider;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`provider-btn-${preset.id}`}
                  onClick={() => handleSelectProvider(preset.id)}
                  className="text-left px-3 py-2 rounded-[4px] border cursor-pointer transition-colors"
                  style={{
                    backgroundColor: isSelected ? 'var(--sv-amber-wash)' : 'var(--sv-bg)',
                    borderColor: isSelected ? 'var(--sv-amber-border)' : 'var(--sv-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>{preset.label}</span>
                    <span
                      className="text-[11px]"
                      style={{ color: st?.configured ? 'var(--sv-ok)' : 'var(--sv-ink-subtle)' }}
                    >
                      {st?.configured ? '已配置' : '未配置'}
                    </span>
                  </div>
                  <div className="mt-0.5 sv-mono text-[11px] truncate" style={{ color: 'var(--sv-ink-subtle)' }}>
                    {st?.hint ?? `${preset.defaultHost} · ${preset.wireLabel}`}
                  </div>
                </button>
              );
            })}
          </div>

          <form onSubmit={(e) => void handleSaveKey(e)} className="sv-card p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span style={{ fontWeight: 600 }}>
                配置 {activePreset.label}（{activePreset.id}）
              </span>
              {activeStatus?.configured && (
                <button
                  type="button"
                  data-testid="keychain-delete-btn"
                  className="sv-btn text-xs"
                  style={{ color: 'var(--sv-danger)' }}
                  onClick={() => void handleDeleteKey(selectedProvider)}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  清除密钥
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label
                  htmlFor="sv-keychain-apikey"
                  className="block text-[11px]"
                  style={{ color: 'var(--sv-ink-muted)', fontWeight: 600 }}
                >
                  API Key（仅写入钥匙串，不留明文）
                </label>
                <input
                  id="sv-keychain-apikey"
                  data-testid="keychain-apikey-input"
                  type="password"
                  autoComplete="off"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="sk-..."
                  className="w-full px-2.5 py-1.5 rounded-[8px] sv-mono text-xs"
                  style={{
                    backgroundColor: 'var(--sv-bg)',
                    border: '1px solid var(--sv-border-strong)',
                    color: 'var(--sv-ink)',
                  }}
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="sv-keychain-host"
                  className="block text-[11px]"
                  style={{ color: 'var(--sv-ink-muted)', fontWeight: 600 }}
                >
                  授权目标 Host（变更需重新确认）
                </label>
                <input
                  id="sv-keychain-host"
                  data-testid="keychain-host-input"
                  type="text"
                  value={allowedHostInput}
                  onChange={(e) => {
                    setAllowedHostInput(e.target.value);
                    setHostError(null);
                  }}
                  placeholder="api.deepseek.com 或 127.0.0.1:3425"
                  className="w-full px-2.5 py-1.5 rounded-[8px] sv-mono text-xs"
                  style={{
                    backgroundColor: 'var(--sv-bg)',
                    border: `1px solid ${hostError ? 'var(--sv-danger)' : 'var(--sv-border-strong)'}`,
                    color: 'var(--sv-ink)',
                  }}
                />
              </div>
            </div>

            {hostError && (
              <p className="m-0 text-xs" role="alert" style={{ color: 'var(--sv-danger)' }}>
                {hostError}
              </p>
            )}

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                启动子进程与外部协作者时自动清洗 STARVESSEL_* 与已加载密钥值。
              </span>
              <button
                type="submit"
                data-testid="keychain-save-btn"
                className="sv-btn sv-btn-amber text-xs shrink-0"
                disabled={saving || !apiKeyInput.trim() || !allowedHostInput.trim()}
              >
                <Check size={12} aria-hidden="true" />
                安全保存
              </button>
            </div>
          </form>

          <div
            className="px-3 py-2 rounded-[4px] border text-[11px] leading-[1.55] flex items-start gap-2"
            style={{
              backgroundColor: 'var(--sv-surface)',
              borderColor: 'var(--sv-border)',
              color: 'var(--sv-ink-muted)',
            }}
          >
            <ShieldAlert size={14} aria-hidden="true" className="shrink-0 mt-0.5" style={{ color: 'var(--sv-amber-ink)' }} />
            <span>
              <strong>诚实安全说明：</strong>macOS Keychain 按代码签名身份实施条目级访问控制；Windows 凭据管理器按登录会话隔离，可防配置文件与 WebView 泄露，但无法阻止同用户下未沙箱的恶意本地命令调用 Win32 API 读密。
            </span>
          </div>
        </section>

        {/* Section 2: Direction-B External Peers */}
        <section className="space-y-2" aria-label="外部协同引擎">
          <h2 className="m-0 text-xs flex items-center gap-1.5" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
            <Cpu size={13} aria-hidden="true" style={{ color: 'var(--sv-indigo-ink)' }} />
            2. Direction-B 开放协议协同引擎（v2.0 首发双驱动）
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {peers.map((peer) => (
              <div key={peer.id} className="sv-card-indigo px-3 py-2 text-xs flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate" style={{ color: 'var(--sv-indigo-ink)', fontWeight: 600 }}>
                    ◈ {peer.name}
                  </div>
                  <div className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-muted)' }}>
                    driver: {peer.driver} {peer.version ? `· ${peer.version}` : ''}
                  </div>
                </div>
                <span
                  className="text-[11px] px-1.5 py-0.5 rounded-[4px] shrink-0"
                  style={{
                    backgroundColor: 'var(--sv-card)',
                    color: peer.available ? 'var(--sv-ok)' : 'var(--sv-ink-subtle)',
                  }}
                >
                  {peer.available ? '就绪' : '未检出'}
                </span>
              </div>
            ))}
          </div>
        </section>

        {/* Section 3: Theme preference */}
        <section className="space-y-2" aria-label="外观主题">
          <h2 className="m-0 text-xs" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
            3. 纸墨主题偏好
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { value: 'light', label: '微暖晨纸 (#FAF9F7)' },
                { value: 'dark', label: '微暖星夜 (#121316 · 零投影)' },
                { value: 'system', label: '跟随系统外观' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                className="sv-btn text-xs"
                aria-pressed={themePreference === opt.value}
                onClick={() => onSetTheme(opt.value)}
                style={
                  themePreference === opt.value
                    ? {
                        backgroundColor: 'var(--sv-amber-wash)',
                        borderColor: 'var(--sv-amber-border)',
                        color: 'var(--sv-amber-ink)',
                        fontWeight: 600,
                      }
                    : undefined
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </section>
      </div>
    </dialog>
  );
}
