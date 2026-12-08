import { useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, LogIn, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { api } from '../api';
import { Spinner } from './ui';
import type { AccountInfo, MicrosoftLoginChallenge, MicrosoftLoginStatus } from '@shared/types';

interface Props {
  open: boolean;
  onClose: () => void;
  onSuccess: (account: AccountInfo) => void;
}

export function MicrosoftLoginModal({ open, onClose, onSuccess }: Props) {
  const [challenge, setChallenge] = useState<MicrosoftLoginChallenge | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const successRef = useRef(false);
  const successHandler = useRef(onSuccess);
  const closeHandler = useRef(onClose);
  successHandler.current = onSuccess;
  closeHandler.current = onClose;

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let pollTimer: number | undefined;
    let countdown: number | undefined;

    setChallenge(null);
    setError('');
    setBusy(true);
    setCopied(false);
    successRef.current = false;

    const start = async () => {
      try {
        const data = await api.post<MicrosoftLoginChallenge>('/auth/microsoft/start');
        if (disposed) return;
        setChallenge(data);
        setRemaining(data.expiresIn);
        setBusy(false);

        countdown = window.setInterval(() => {
          setRemaining((value) => Math.max(0, value - 1));
        }, 1000);

        const delay = Math.max(3, data.interval) * 1000;
        const poll = async () => {
          if (disposed || successRef.current) return;
          try {
            const status = await api.post<MicrosoftLoginStatus>('/auth/microsoft/poll', { id: data.id });
            if (disposed) return;
            if (status.status === 'ok' && status.account) {
              successRef.current = true;
              window.clearInterval(countdown);
              successHandler.current(status.account);
              return;
            }
            pollTimer = window.setTimeout(poll, delay);
          } catch (e) {
            if (disposed) return;
            window.clearInterval(countdown);
            setError(e instanceof Error ? e.message : String(e));
            setBusy(false);
          }
        };
        pollTimer = window.setTimeout(poll, delay);
      } catch (e) {
        if (disposed) return;
        setError(e instanceof Error ? e.message : String(e));
        setBusy(false);
      }
    };

    void start();
    return () => {
      disposed = true;
      if (pollTimer) window.clearTimeout(pollTimer);
      if (countdown) window.clearInterval(countdown);
    };
  }, [open, attempt]);

  if (!open) return null;

  function close() {
    closeHandler.current();
  }

  async function copyCode() {
    if (!challenge) return;
    try {
      await navigator.clipboard.writeText(challenge.userCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  const minutes = Math.floor(remaining / 60);
  const seconds = String(remaining % 60).padStart(2, '0');

  return (
    <div className="modal-mask" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal ms-login" role="dialog" aria-modal="true" aria-labelledby="ms-login-title">
        <button className="ms-login-close" onClick={onClose} title="关闭">
          <X size={16} />
        </button>
        <div className="ms-login-head">
          <span className="ms-login-mark">
            <ShieldCheck size={20} />
          </span>
          <div>
            <h3 className="modal-title" id="ms-login-title">
              微软正版登录
            </h3>
            <p className="modal-sub" style={{ marginBottom: 0 }}>
              登录一次，之后启动游戏会自动带着正版身份
            </p>
          </div>
        </div>

        {error ? (
          <div className="ms-login-error">
            <div>{error}</div>
            <button
              className="btn"
              style={{ marginTop: 12 }}
              onClick={() => setAttempt((n) => n + 1)}
            >
              <RefreshCw size={14} /> 重新获取验证码
            </button>
          </div>
        ) : busy || !challenge ? (
          <div className="ms-login-loading">
            <Spinner size={20} />
            <span>正在向微软申请验证码…</span>
          </div>
        ) : (
          <>
            <ol className="ms-login-steps">
              <li>
                打开{' '}
                <a href={challenge.verificationUri} target="_blank" rel="noreferrer">
                  {challenge.verificationUri.replace(/^https?:\/\//, '')} <ExternalLink size={12} />
                </a>{' '}
                并输入下面的代码
              </li>
              <li>用要登录的微软账号确认，并允许 Minecraft 访问</li>
            </ol>

            <div className="ms-login-codebox">
              <span className="ms-login-code">{challenge.userCode}</span>
              <button className="btn sm ghost" onClick={() => void copyCode()} title="复制验证码">
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? '已复制' : '复制'}
              </button>
            </div>

            <div className="ms-login-wait">
              <Spinner size={15} />
              <span>等待你在浏览器里完成确认…</span>
              <span className="ms-login-countdown">
                {minutes}:{seconds}
              </span>
            </div>
            <div className="ms-login-bar">
              <span style={{ width: `${challenge.expiresIn ? (remaining / challenge.expiresIn) * 100 : 0}%` }} />
            </div>
          </>
        )}

        <div className="modal-actions" style={{ justifyContent: 'space-between' }}>
          <span className="muted" style={{ fontSize: 11.5 }}>
            <LogIn size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
            令牌只保存在本机，不会上传
          </span>
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
