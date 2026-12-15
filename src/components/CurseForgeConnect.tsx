import { useEffect, useState } from 'react';
import { AlertCircle, Check, ExternalLink, KeyRound, Unplug } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../state/AppContext';
import { useTaskCenter } from '../state/TaskCenter';
import { Modal, Spinner, Tag } from './ui';

interface TestResult {
  ok: boolean;
  message?: string;
  error?: string;
}

/**
 * CurseForge 官方搜索需要 API Key。这个弹窗负责“验证 Key → 保存到本机”，
 * 让下载页和设置页共用同一套连接流程。
 */
export function CurseForgeConnect({
  open,
  onClose,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  onChanged?: (apiKey: string) => void;
}) {
  const { settings, saveSettings } = useApp();
  const { toast } = useTaskCenter();
  const savedKey = settings?.cfApiKey?.trim() ?? '';
  const [apiKey, setApiKey] = useState('');
  const [testing, setTesting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setApiKey('');
    setStatus(null);
  }, [open]);

  async function connect() {
    const typed = apiKey.trim();
    if (!typed && !savedKey) {
      setStatus({ ok: false, text: '先粘贴 CurseForge API Key，再点“测试并连接”。' });
      return;
    }
    setTesting(true);
    setStatus(null);
    try {
      const result = await api.post<TestResult>('/content/curseforge/test', {
        apiKey: typed || undefined,
      });
      if (!result.ok) {
        setStatus({ ok: false, text: result.error || '连接失败，请检查 API Key。' });
        return;
      }
      if (typed && typed !== savedKey) {
        await saveSettings({ cfApiKey: typed });
        onChanged?.(typed);
        toast('CurseForge 已连接，现在可以搜索和下载了', 'success');
      } else {
        toast('CurseForge 连接正常', 'success');
      }
      onClose();
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : '连接失败' });
    } finally {
      setTesting(false);
    }
  }

  async function disconnect() {
    setDisconnecting(true);
    try {
      await saveSettings({ cfApiKey: '' });
      onChanged?.('');
      toast('已断开 CurseForge', 'info');
      onClose();
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : '断开失败' });
    } finally {
      setDisconnecting(false);
    }
  }

  const busy = testing || disconnecting;

  return (
    <Modal
      open={open}
      title="连接 CurseForge"
      sub="连接后可以直接搜索、查看版本并从 CurseForge 下载"
      onClose={() => !busy && onClose()}
      width={520}
      footer={
        <>
          {savedKey && (
            <button className="btn ghost" onClick={() => void disconnect()} disabled={busy}>
              {disconnecting ? <Spinner size={14} /> : <Unplug size={14} />} 断开连接
            </button>
          )}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={() => void connect()} disabled={busy}>
            {testing ? <Spinner size={14} /> : <KeyRound size={14} />}
            {savedKey && !apiKey.trim() ? '测试连接' : '测试并连接'}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '9px 11px',
            borderRadius: 10,
            background: savedKey ? 'var(--success-soft, rgba(34, 150, 83, 0.1))' : 'var(--surface-2, rgba(120, 120, 140, 0.08))',
            fontSize: 12.5,
          }}
        >
          {savedKey ? <Check size={15} color="var(--success, #229653)" /> : <KeyRound size={15} />}
          <span style={{ flex: 1 }}>
            {savedKey ? '本机已保存 CurseForge API Key' : '还没有连接 CurseForge'}
          </span>
          <Tag color={savedKey ? 'green' : 'neutral'}>{savedKey ? '已配置' : '未连接'}</Tag>
        </div>

        <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.75 }}>
          CurseForge 官方搜索接口需要免费的 API Key，Key 只保存在这台电脑上，不会发给除 CurseForge 以外的服务器。
        </div>

        <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, lineHeight: 1.65 }}>
          <li>打开 CurseForge Console，登录你的 CurseForge 账号。</li>
          <li>进入 API Keys，创建一个新的 Key（名字随便填，例如 Hoshino Launcher）。</li>
          <li>复制 Key，粘贴到下面，点“测试并连接”。</li>
        </ol>

        <a
          className="btn ghost"
          href="https://console.curseforge.com/"
          target="_blank"
          rel="noreferrer"
          style={{ alignSelf: 'flex-start' }}
        >
          <ExternalLink size={14} /> 打开 CurseForge Console
        </a>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>CurseForge API Key</span>
          <input
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={savedKey ? '留空可测试已保存的 Key；输入新 Key 可替换' : '粘贴 CurseForge API Key'}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !busy) void connect();
            }}
          />
        </label>

        <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.65 }}>
          没有 Key 时，仍然可以把 CurseForge 项目的完整链接或 slug 粘贴到下载中心搜索框里，直接打开项目下载。
        </div>

        {status && (
          <div
            className="row gap-8"
            style={{
              alignItems: 'flex-start',
              color: status.ok ? 'var(--success, #229653)' : 'var(--danger)',
              fontSize: 12.5,
              lineHeight: 1.6,
              wordBreak: 'break-word',
            }}
          >
            {status.ok ? <Check size={15} style={{ flexShrink: 0, marginTop: 2 }} /> : <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />}
            <span>{status.text}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
