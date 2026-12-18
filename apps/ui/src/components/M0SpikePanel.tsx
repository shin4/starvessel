import { useEffect, useState } from 'react';
import { Activity, KeyRound, Keyboard, Play, ShieldCheck, Square, X } from 'lucide-react';
import type { CoreClient, KeychainStatus } from '../core/client';
import type { FpsStats } from '../hooks/useFpsMeter';
import type { ImeTelemetryEvent } from '../hooks/useImeTextarea';
import { MarkdownBlocks } from './MarkdownBlocks';

export interface M0SpikePanelProps {
  client: CoreClient;
  fpsStats: FpsStats;
  isStreamingStress: boolean;
  onStartStress: () => void;
  onStopStress: () => void;
  isComposing: boolean;
  imeTelemetry: ImeTelemetryEvent[];
  onToggleSimComposing: () => void;
  onTriggerHighImpactConfirm: () => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const CSP_SECURITY_SAMPLE = `远端图片拦截测试：![远程架构图](https://cdn.example.invalid/starvessel-csp-probe.png)

原始 HTML 拦截测试：<script>alert("xss")</script><img src=x onerror="alert(1)" />

工作区合法路径：![本地预览](docs/jwt-flow.svg)

越界路径拦截：![越界探测](../../.ssh/id_rsa)`;

export function M0SpikePanel({
  client,
  fpsStats,
  isStreamingStress,
  onStartStress,
  onStopStress,
  isComposing,
  imeTelemetry,
  onToggleSimComposing,
  onTriggerHighImpactConfirm,
  onClose,
  onNotify,
}: M0SpikePanelProps) {
  const [keyStatus, setKeyStatus] = useState<KeychainStatus | null>(null);
  const hasGetMethod = 'get' in client.host.keychain;

  useEffect(() => {
    void client.host.keychain
      .status('deepseek')
      .then(setKeyStatus)
      .catch(() => setKeyStatus({ configured: false }));
  }, [client]);

  const handleSaveDemoKey = async () => {
    await client.host.keychain.set('deepseek', 'sk-demo-0000-8842', 'api.deepseek.com');
    const updated = await client.host.keychain.status('deepseek');
    setKeyStatus(updated);
    onNotify('已绑定目标 Host (api.deepseek.com) 写入系统钥匙串，明文不回传 WebView');
  };

  return (
    <section
      data-testid="m0-spike-panel"
      aria-label="M0-1 技术门禁验证台"
      className="shrink-0 border-b px-6 py-3 max-h-[42vh] sv-scroll"
      style={{
        backgroundColor: 'var(--sv-surface)',
        borderColor: 'var(--sv-border)',
      }}
    >
      <div className="max-w-[780px] mx-auto space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs" style={{ fontWeight: 600, color: 'var(--sv-ink)' }}>
              M0-1 双端技术门禁验证台
            </span>
            <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
              CoreClient ({client.mode}) · 零 @tauri-apps 泄漏
            </span>
          </div>
          <button type="button" className="sv-btn sv-btn-ghost" aria-label="收起 M0-1 验证台" onClick={onClose}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {/* Card 1: 200 tok/s Streaming Markdown + FPS Meter */}
          <div className="sv-card p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs" style={{ fontWeight: 600 }}>
                <Activity size={13} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
                200 tok/s 流式 Markdown 帧率
              </span>
              <span
                data-testid="fps-readout"
                className="sv-mono sv-tabular text-xs px-1.5 py-0.5 rounded-[4px]"
                style={{
                  backgroundColor: fpsStats.fps >= 55 ? 'var(--sv-ok-wash)' : 'var(--sv-amber-wash)',
                  color: fpsStats.fps >= 55 ? 'var(--sv-ok)' : 'var(--sv-amber-ink)',
                  fontWeight: 600,
                }}
              >
                {fpsStats.paused ? '后台暂停' : `${fpsStats.fps} FPS · p95 ${fpsStats.p95FrameMs}ms`}
              </span>
            </div>
            <p className="m-0 text-[11px]" style={{ color: 'var(--sv-ink-muted)' }}>
              30ms 节流合并推送 + 已落定块 memo 隔离 + <code className="sv-mono">content-visibility: auto</code>，目标 ≥ 60fps。
            </p>
            <div className="flex items-center gap-2">
              {isStreamingStress ? (
                <button type="button" className="sv-btn text-xs" onClick={onStopStress}>
                  <Square size={12} aria-hidden="true" />
                  停止压测
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="start-stress-btn"
                  className="sv-btn sv-btn-amber text-xs"
                  onClick={onStartStress}
                >
                  <Play size={12} aria-hidden="true" />
                  启动 200 tok/s 压测
                </button>
              )}
            </div>
          </div>

          {/* Card 2: CJK IME & 40px Downgrade Bar Telemetry */}
          <div className="sv-card p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs" style={{ fontWeight: 600 }}>
                <Keyboard size={13} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
                CJK IME 50ms 防抖 &amp; 40px 降级条
              </span>
              <span
                data-testid="spike-ime-state"
                className="sv-mono text-[11px] px-1.5 py-0.5 rounded-[4px]"
                style={{
                  backgroundColor: isComposing ? 'var(--sv-amber-wash)' : 'var(--sv-surface)',
                  color: isComposing ? 'var(--sv-amber-ink)' : 'var(--sv-ink-muted)',
                }}
              >
                {isComposing ? 'isComposing = true' : 'isComposing = false'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="sim-ime-toggle"
                className="sv-btn text-xs"
                onClick={onToggleSimComposing}
              >
                {isComposing ? '结束模拟组字' : '模拟中文组字态'}
              </button>
              <button type="button" className="sv-btn text-xs" onClick={onTriggerHighImpactConfirm}>
                触发配置写保护确认卡
              </button>
            </div>
            <div className="sv-mono text-[11px] max-h-14 overflow-y-auto space-y-0.5" style={{ color: 'var(--sv-ink-subtle)' }}>
              {imeTelemetry.length === 0 ? (
                <span>在下方输入框用拼音/五笔打字或点击模拟按钮观察事件…</span>
              ) : (
                imeTelemetry.slice(0, 3).map((ev) => (
                  <div key={ev.id} className="truncate sv-tabular">
                    [{ev.timeStamp}ms] {ev.detail}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Card 3: Strict CSP Remote Image & sv-asset:// Scope */}
          <div className="sv-card p-3 space-y-1.5 md:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs" style={{ fontWeight: 600 }}>
                <ShieldCheck size={13} aria-hidden="true" style={{ color: 'var(--sv-ok)' }} />
                WebView CSP 远程图片拦截 · 零原始 HTML · sv-asset:// 域隔离
              </span>
              <span className="inline-flex items-center gap-1.5 sv-mono text-[11px] flex-wrap" style={{ color: 'var(--sv-ink-subtle)' }}>
                <KeyRound size={11} aria-hidden="true" />
                <span>
                  keychain.get: {hasGetMethod ? '违规暴露!' : '已移除'} ·{' '}
                  {keyStatus?.configured ? keyStatus.hint : '未配置'}
                </span>
                <button
                  type="button"
                  className="underline bg-transparent border-0 p-0 cursor-pointer text-inherit whitespace-nowrap shrink-0"
                  style={{ color: 'var(--sv-amber-ink)' }}
                  onClick={() => void handleSaveDemoKey()}
                >
                  测试写入
                </button>
              </span>
            </div>
            <div className="text-xs">
              <MarkdownBlocks text={CSP_SECURITY_SAMPLE} client={client} onNotify={onNotify} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
