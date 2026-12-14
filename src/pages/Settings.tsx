import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cpu,
  Download,
  FolderOpen,
  Gamepad2,
  HardDrive,
  Info,
  KeyRound,
  LogIn,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  User,
  type LucideIcon,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { useTaskCenter } from '../state/TaskCenter';
import { api, formatBytes, ApiError } from '../api';
import { navigate } from '../router';
import { ConfirmDialog, Field, PageHeader, Spinner, Tag } from '../components/ui';
import { MicrosoftLoginModal } from '../components/MicrosoftLoginModal';
import type { AccountList, JavaInfo, Settings, UpdateInfo, UpdateInstallResult } from '@shared/types';

type SectionKey = 'account' | 'game' | 'download' | 'appearance' | 'system';

const SECTIONS: { key: SectionKey; label: string; icon: LucideIcon; hint: string }[] = [
  { key: 'account', label: '账户', icon: User, hint: '名字会显示在游戏里' },
  { key: 'game', label: '游戏', icon: Gamepad2, hint: '目录、内存和 Java' },
  { key: 'download', label: '下载', icon: Download, hint: '资源和 API Key' },
  { key: 'appearance', label: '外观', icon: Palette, hint: '主题与配色' },
  { key: 'system', label: '系统信息', icon: Cpu, hint: '运行环境一览' },
];

const THEME_COLORS = ['#c2547c', '#4f74b8', '#b8861f', '#8b5cf6', '#e11d48', '#0ea5e9', '#16a34a', '#64748b'];

const DOWNLOAD_SOURCES: { value: Settings['downloadSource']; label: string; hint: string }[] = [
  { value: 'auto', label: '自动（推荐）', hint: '先试官方源，慢了自动换镜像' },
  { value: 'official', label: '官方源', hint: 'Mojang 官方，最权威' },
  { value: 'bmclapi', label: 'BMCLAPI 镜像', hint: '国内下载更快' },
];

const EDITABLE_KEYS = [
  'playerName',
  'gameDir',
  'memoryMB',
  'javaPath',
  'jvmArgs',
  'versionIsolation',
  'autoRepairFiles',
  'downloadSource',
  'cfApiKey',
  'themeMode',
  'themeColor',
  'updateFeed',
  'autoCheckUpdate',
] as const;

type Draft = Pick<Settings, (typeof EDITABLE_KEYS)[number]>;

function toDraft(s: Settings): Draft {
  return {
    playerName: s.playerName,
    gameDir: s.gameDir,
    memoryMB: s.memoryMB,
    javaPath: s.javaPath,
    jvmArgs: s.jvmArgs,
    versionIsolation: s.versionIsolation,
    autoRepairFiles: s.autoRepairFiles ?? true,
    downloadSource: s.downloadSource,
    cfApiKey: s.cfApiKey,
    themeMode: s.themeMode,
    themeColor: s.themeColor,
    updateFeed: s.updateFeed ?? '',
    autoCheckUpdate: s.autoCheckUpdate ?? true,
  };
}

export default function SettingsPage() {
  const {
    settings,
    system,
    account,
    accounts,
    activeAccountId,
    saveSettings,
    refreshVersions,
    refreshSystem,
    refreshAccount,
    switchAccount,
  } = useApp();
  const { toast } = useTaskCenter();

  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [javas, setJavas] = useState<JavaInfo[]>([]);
  const [javaLoading, setJavaLoading] = useState(false);
  const [javaError, setJavaError] = useState('');
  const [activeSection, setActiveSection] = useState<SectionKey>('account');
  const [manualJava, setManualJava] = useState(false);
  const [accountLoading, setAccountLoading] = useState(true);
  const [loginOpen, setLoginOpen] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState<string | null>(null);
  const [offlineName, setOfflineName] = useState('');
  const [addingOffline, setAddingOffline] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [removingAccount, setRemovingAccount] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState('');
  const [downloadingUpdate, setDownloadingUpdate] = useState(false);
  const [downloadedPath, setDownloadedPath] = useState('');
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    setAccountLoading(true);
    void refreshAccount().finally(() => setAccountLoading(false));
  }, [refreshAccount]);

  async function chooseAccount(id: string) {
    if (id === activeAccountId) return;
    setSwitchingAccount(id);
    try {
      await switchAccount(id);
      toast('已切换账户，下次启动使用这个身份', 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : '切换失败', 'error');
    } finally {
      setSwitchingAccount(null);
    }
  }

  async function createOffline() {
    const name = offlineName.trim();
    if (!name) return;
    setAddingOffline(true);
    try {
      await api.post<{ account: AccountList['accounts'][number] }>('/auth/accounts/offline', { name });
      await refreshAccount();
      setOfflineName('');
      toast(`已创建离线账户 ${name}`, 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : '创建离线账户失败', 'error');
    } finally {
      setAddingOffline(false);
    }
  }

  async function removeAccount() {
    if (!removeTarget) return;
    setRemovingAccount(true);
    try {
      await api.del(`/auth/accounts/${encodeURIComponent(removeTarget)}`);
      await refreshAccount();
      setRemoveTarget(null);
      toast('账户已移除', 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : '移除失败', 'error');
    } finally {
      setRemovingAccount(false);
    }
  }

  async function checkUpdate() {
    setCheckingUpdate(true);
    setUpdateError('');
    setDownloadedPath('');
    setInstallingUpdate(false);
    try {
      const info = await api.get<UpdateInfo>('/update/check');
      setUpdateInfo(info);
      if (!info.configured) setUpdateError('还没有设置更新源，先填一个 GitHub 仓库或更新清单地址');
      else if (!info.hasUpdate) toast('已经是最新版本', 'success');
    } catch (e) {
      setUpdateError(e instanceof Error ? e.message : '检查更新失败');
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function downloadUpdate() {
    if (!updateInfo?.url) return;
    setDownloadingUpdate(true);
    setUpdateError('');
    try {
      const { taskId } = await api.post<{ taskId: string }>('/update/download', {
        url: updateInfo.url,
        name: updateInfo.assetName || 'HoshinoLauncher-update.exe',
      });
      const deadline = Date.now() + 10 * 60 * 1000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1200));
        const tasks = await api.get<{ id: string; state: string; result?: { path?: string }; error?: string }[]>('/tasks');
        const task = tasks.find((t) => t.id === taskId);
        if (!task) continue;
        if (task.state === 'done') {
          setDownloadedPath(task.result?.path || '');
          toast('更新包已下载', 'success');
          break;
        }
        if (task.state === 'error') throw new Error(task.error || '下载更新失败');
        if (task.state === 'cancelled') throw new Error('下载已取消');
      }
      if (Date.now() >= deadline) throw new Error('下载超时，请检查网络后重试');
    } catch (e) {
      setUpdateError(e instanceof Error ? e.message : '下载更新失败');
    } finally {
      setDownloadingUpdate(false);
    }
  }

  async function runInstaller() {
    if (!downloadedPath || installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateError('');
    try {
      const res = await api.post<UpdateInstallResult>('/update/install', { path: downloadedPath });
      toast(res.message || '更新已准备，启动器将自动重启', 'success');
      if (res.restarting && window.launcher?.quit) {
        // Give the toast a moment to render, then let the helper wait for this process.
        window.setTimeout(() => window.launcher?.quit?.(), 900);
      }
    } catch (e) {
      setInstallingUpdate(false);
      setUpdateError(e instanceof Error ? e.message : '无法安装更新');
    }
  }

  const dirtyRef = useRef(false);
  useEffect(() => {
    if (!settings) return;
    // 有未保存改动时不覆盖草稿，免得后台刷新把用户正在改的内容冲掉
    if (dirtyRef.current) return;
    setDraft(toDraft(settings));
    setManualJava(!!settings.javaPath && !javas.some((j) => j.path === settings.javaPath));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const loadJava = useCallback(async (force = false) => {
    setJavaLoading(true);
    setJavaError('');
    try {
      const list = await api.get<JavaInfo[]>('/java', force ? { force: 1 } : undefined);
      setJavas(Array.isArray(list) ? list : []);
    } catch (e) {
      setJavas([]);
      setJavaError(e instanceof Error ? e.message : String(e));
    } finally {
      setJavaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadJava();
  }, [loadJava]);

  const dirty = useMemo(() => {
    if (!settings || !draft) return false;
    const base = toDraft(settings);
    return EDITABLE_KEYS.some((k) => base[k] !== draft[k]);
  }, [settings, draft]);
  dirtyRef.current = dirty;

  const canInstallUpdate = updateInfo?.installMode === 'zip' || updateInfo?.installMode === 'portable';
  const updateModeText =
    updateInfo?.installMode === 'portable'
      ? '便携版 · 更新会替换当前 exe'
      : updateInfo?.installMode === 'zip'
        ? '文件夹版 · 就地替换启动器文件'
        : updateInfo?.installMode === 'installed'
          ? '只读目录 · 请解压到可写目录后再更新'
          : '开发模式 · 不支持自动替换';

  function patch<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  async function save() {
    if (!draft || saving) return;
    const name = draft.playerName.trim();
    if (!name) {
      toast('玩家名不能为空', 'error');
      return;
    }
    const mem = Number(draft.memoryMB);
    if (!Number.isFinite(mem) || mem < 512) {
      toast('内存至少给 512 MB', 'error');
      return;
    }
    const gameDirChanged = !!settings && settings.gameDir !== draft.gameDir;
    setSaving(true);
    try {
      await saveSettings({ ...draft, playerName: name, memoryMB: Math.round(mem) });
      if (gameDirChanged) await refreshVersions();
      await refreshSystem();
      toast('设置已保存', 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function doReset() {
    setResetting(true);
    try {
      await api.post('/settings/reset');
      // 用空 patch 把最新设置同步回上下文（PUT 会合并空对象，不会改值）
      await saveSettings({});
      await Promise.all([refreshVersions(), refreshSystem()]);
      setResetting(false);
      setResetOpen(false);
      toast('已经恢复默认设置', 'success');
    } catch (e) {
      setResetting(false);
      toast(e instanceof Error ? e.message : '恢复默认失败', 'error');
    }
  }

  async function openGameDir() {
    const path = draft?.gameDir || settings?.gameDir;
    if (!path) return;
    try {
      await api.post('/system/open-folder', { path });
    } catch (e) {
      toast(e instanceof Error ? e.message : '打不开目录', 'error');
    }
  }

  if (!settings || !draft) {
    return (
      <div className="page">
        <PageHeader title="设置" sub="调好一次，之后都按这个来" />
        <div className="page-body">
          <div className="card card-pad">
            <Spinner size={18} /> <span className="muted-line">正在读取设置…</span>
          </div>
        </div>
      </div>
    );
  }

  const memValue = Number(draft.memoryMB) || 0;

  return (
    <div className="page">
      <PageHeader
        title="设置"
        sub="调好一次，之后都按这个来"
        actions={
          <>
            <button className="btn ghost" onClick={() => setResetOpen(true)} disabled={saving}>
              <RotateCcw size={15} /> 恢复默认
            </button>
            {dirty ? (
              <button className="btn primary" onClick={() => void save()} disabled={saving}>
                {saving ? <Spinner size={15} /> : <Save size={15} />}
                {saving ? '保存中…' : '保存'}
              </button>
            ) : (
              <span className="save-chip">
                <Check size={14} /> 已保存
              </span>
            )}
          </>
        }
      />

      <div className="page-body">
        <div className="settings-layout">
          <nav className="settings-nav">
            {SECTIONS.map((s) => (
              <button
                key={s.key}
                className={`settings-nav-item ${activeSection === s.key ? 'active' : ''}`}
                onClick={() => {
                  setActiveSection(s.key);
                  sectionRefs.current[s.key]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              >
                <s.icon size={15} />
                <span className="grow" style={{ textAlign: 'left' }}>
                  {s.label}
                </span>
              </button>
            ))}
            {dirty && <div className="settings-dirty">有未保存的修改</div>}
          </nav>

          <div className="settings-main">
            <section
              className="settings-section"
              ref={(el) => {
                sectionRefs.current.account = el;
              }}
            >
              <div className="card-title">
                <User size={15} /> 账户
              </div>
              {accountLoading ? (
                <div className="muted-line">
                  <Spinner size={15} /> 正在读取账号…
                </div>
              ) : (
                <>
                  <div className="account-list">
                    {accounts.length === 0 && (
                      <div className="account-empty">还没有账户。创建一个离线账户，或者登录微软正版。</div>
                    )}
                    {accounts.map((item) => {
                      const current = item.id === activeAccountId;
                      return (
                        <div key={item.id} className={`account-card ${current ? 'account-card-active' : ''}`}>
                          <span className="account-avatar">
                            {item.avatarUrl ? <img src={item.avatarUrl} alt="" /> : <User size={22} />}
                          </span>
                          <div className="account-main">
                            <div className="account-name">
                              {item.name}
                              {item.type === 'microsoft' ? <Tag color="green">微软正版</Tag> : <Tag>离线</Tag>}
                              {current && <Tag color="orange">正在使用</Tag>}
                            </div>
                            <div className="account-meta mono">
                              {item.type === 'microsoft' ? item.uuid : '离线账户 · 本地 UUID'}
                            </div>
                          </div>
                          <div className="account-actions">
                            {current ? (
                              <span className="account-current"><Check size={14} /> 当前</span>
                            ) : (
                              <button
                                className="btn ghost"
                                onClick={() => void chooseAccount(item.id)}
                                disabled={switchingAccount !== null}
                              >
                                {switchingAccount === item.id ? <Spinner size={13} /> : <LogIn size={14} />}
                                使用
                              </button>
                            )}
                            <button
                              className="icon-btn danger-hover"
                              title="移除账户"
                              onClick={() => setRemoveTarget(item.id)}
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="account-add">
                    <div className="account-add-offline">
                      <input
                        className="input"
                        value={offlineName}
                        maxLength={16}
                        placeholder="新离线账户名，如 Steve"
                        onChange={(e) => setOfflineName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void createOffline();
                        }}
                      />
                      <button
                        className="btn"
                        onClick={() => void createOffline()}
                        disabled={addingOffline || !offlineName.trim()}
                      >
                        {addingOffline ? <Spinner size={13} /> : <Plus size={14} />}
                        创建离线账户
                      </button>
                    </div>
                    <button className="btn primary" onClick={() => setLoginOpen(true)}>
                      <LogIn size={14} /> 登录微软正版
                    </button>
                  </div>

                  <div className="settings-note">
                    <Info size={14} />
                    <span>
                      当前启动身份：{account ? `${account.name}（${account.type === 'microsoft' ? '微软正版' : '离线'}）` : '未选择'}
                      。切换账户后，下次启动游戏就会使用新身份；正版账户的玩家名由微软档案决定。
                    </span>
                  </div>
                </>
              )}
            </section>

            <section
              className="settings-section"
              ref={(el) => {
                sectionRefs.current.game = el;
              }}
            >
              <div className="card-title">
                <Gamepad2 size={15} /> 游戏
              </div>

              <Field label="游戏目录" desc="版本、模组和存档都放在这里">
                <div className="row gap-8">
                  <input
                    className="input grow mono"
                    value={draft.gameDir}
                    onChange={(e) => patch('gameDir', e.target.value)}
                    spellCheck={false}
                  />
                  <button className="btn" onClick={() => void openGameDir()} title="在资源管理器里打开">
                    <FolderOpen size={15} /> 打开
                  </button>
                </div>
              </Field>

              <Field label="内存" desc={`分配给游戏的内存，当前 ${memValue} MB（建议 2048–8192）`}>
                <div className="row gap-10">
                  <input
                    className="mem-range grow"
                    type="range"
                    min={512}
                    max={16384}
                    step={256}
                    value={Math.min(Math.max(memValue, 512), 16384)}
                    onChange={(e) => patch('memoryMB', Number(e.target.value))}
                  />
                  <input
                    className="input"
                    type="number"
                    min={512}
                    max={65536}
                    step={256}
                    style={{ width: 110 }}
                    value={draft.memoryMB}
                    onChange={(e) => patch('memoryMB', Number(e.target.value))}
                  />
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    MB
                  </span>
                </div>
              </Field>

              <Field label="Java" desc="自动扫描到的 Java 都在这里，也可以手动填路径">
                <div className="row gap-8">
                  {manualJava ? (
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder="C:\\Program Files\\Java\\bin\\javaw.exe"
                      value={draft.javaPath}
                      onChange={(e) => patch('javaPath', e.target.value)}
                    />
                  ) : (
                    <select
                      className="select"
                      style={{ flex: 1, maxWidth: 420 }}
                      value={javas.some((j) => j.path === draft.javaPath) ? draft.javaPath : ''}
                      onChange={(e) => patch('javaPath', e.target.value)}
                    >
                      <option value="">自动选择（推荐）</option>
                      {javas.map((j) => (
                        <option key={j.path} value={j.path}>
                          Java {j.major}
                          {j.vendor ? ` · ${j.vendor}` : ''}（{j.version}）
                        </option>
                      ))}
                    </select>
                  )}
                  <button className="btn" onClick={() => setManualJava((v) => !v)}>
                    {manualJava ? '从列表选' : '手动填写'}
                  </button>
                  <button className="btn ghost" onClick={() => void loadJava(true)} disabled={javaLoading} title="重新扫描">
                    {javaLoading ? <Spinner size={14} /> : <RefreshCw size={14} />}
                  </button>
                </div>
                {javaError && <div className="field-error">{javaError}</div>}
                {!javaError && javas.length === 0 && !javaLoading && (
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    没扫到 Java，可以手动填一个 javaw.exe 的路径。
                  </div>
                )}
              </Field>

              <Field label="启动参数" desc="额外的 JVM 参数，不懂就留空">
                <textarea
                  className="input mono jvm-args"
                  rows={2}
                  value={draft.jvmArgs}
                  placeholder="-XX:+UseG1GC"
                  onChange={(e) => patch('jvmArgs', e.target.value)}
                  spellCheck={false}
                />
              </Field>

              <Field label="版本隔离" desc="每个版本用独立的 mods 和存档，不容易互相打架">
                <button
                  className={`switch ${draft.versionIsolation ? 'on' : ''}`}
                  onClick={() => patch('versionIsolation', !draft.versionIsolation)}
                  aria-pressed={draft.versionIsolation}
                />
              </Field>

              <Field
                label="启动前补全文件"
                desc="开始游戏前检查主 jar、依赖库和资源，缺什么补什么；完整校验可在版本页手动点「补全文件」"
              >
                <button
                  className={`switch ${draft.autoRepairFiles ? 'on' : ''}`}
                  onClick={() => patch('autoRepairFiles', !draft.autoRepairFiles)}
                  aria-pressed={draft.autoRepairFiles}
                />
              </Field>
            </section>

            <section
              className="settings-section"
              ref={(el) => {
                sectionRefs.current.download = el;
              }}
            >
              <div className="card-title">
                <Download size={15} /> 下载
              </div>

              <Field label="下载源" desc={DOWNLOAD_SOURCES.find((d) => d.value === draft.downloadSource)?.hint}>
                <div className="chip-group">
                  {DOWNLOAD_SOURCES.map((s) => (
                    <button
                      key={s.value}
                      className={`chip ${draft.downloadSource === s.value ? 'active' : ''}`}
                      onClick={() => patch('downloadSource', s.value)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </Field>

              <Field
                label="CurseForge API Key"
                desc="不填也能用 Modrinth 和 MC百科；填了才能搜索 CurseForge"
              >
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, width: '100%', minWidth: 0 }}>
                  <div className="row gap-8" style={{ width: '100%', minWidth: 0 }}>
                    <input
                      className="input"
                      style={{ flex: 1, maxWidth: 420, minWidth: 0 }}
                      type="password"
                      autoComplete="off"
                      placeholder="留空表示不用 CurseForge"
                      value={draft.cfApiKey}
                      onChange={(e) => patch('cfApiKey', e.target.value)}
                    />
                    {draft.cfApiKey ? <Tag color="green">已填写</Tag> : <Tag>未填写</Tag>}
                  </div>
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    Key 只存在本机，用来帮你搜 CurseForge 上的整合包和模组。去{' '}
                    <a href="https://console.curseforge.com/" target="_blank" rel="noreferrer">
                      console.curseforge.com
                    </a>{' '}
                    申请一个就行。
                  </div>
                </div>
              </Field>
            </section>

            <section
              className="settings-section"
              ref={(el) => {
                sectionRefs.current.appearance = el;
              }}
            >
              <div className="card-title">
                <Palette size={15} /> 外观
              </div>

              <Field label="主题" desc="跟随你的使用习惯，白天晚上都舒服">
                <div className="chip-group">
                  {(['light', 'dark'] as const).map((mode) => (
                    <button
                      key={mode}
                      className={`chip ${draft.themeMode === mode ? 'active' : ''}`}
                      onClick={() => patch('themeMode', mode)}
                    >
                      {mode === 'light' ? '浅色' : '深色'}
                    </button>
                  ))}
                </div>
              </Field>

              <Field label="强调色" desc="按钮和高亮的颜色">
                <div className="color-swatches">
                  {THEME_COLORS.map((c) => (
                    <button
                      key={c}
                      className={`color-swatch ${draft.themeColor?.toLowerCase() === c ? 'active' : ''}`}
                      style={{ background: c }}
                      title={c}
                      onClick={() => patch('themeColor', c)}
                    >
                      {draft.themeColor?.toLowerCase() === c && <Check size={13} color="#fff" />}
                    </button>
                  ))}
                </div>
              </Field>
            </section>

            <section
              className="settings-section"
              ref={(el) => {
                sectionRefs.current.system = el;
              }}
            >
              <div className="card-title">
                <HardDrive size={15} /> 系统信息
              </div>
              {system ? (
                <div className="sysinfo-grid">
                  <div className="sysinfo-item">
                    <span className="sysinfo-label">处理器</span>
                    <span className="sysinfo-value">{system.cpu || '未知'}</span>
                  </div>
                  <div className="sysinfo-item">
                    <span className="sysinfo-label">系统</span>
                    <span className="sysinfo-value">
                      {system.platform} · {system.arch}
                    </span>
                  </div>
                  <div className="sysinfo-item">
                    <span className="sysinfo-label">内存</span>
                    <span className="sysinfo-value">
                      可用 {formatBytes(system.freeMemMB * 1024 * 1024)} / 共 {formatBytes(system.totalMemMB * 1024 * 1024)}
                    </span>
                  </div>
                  <div className="sysinfo-item">
                    <span className="sysinfo-label">Java</span>
                    <span className="sysinfo-value">
                      {system.java?.length
                        ? `Java ${system.java[0].major} · ${system.java.length} 个可用`
                        : '未检测到'}
                    </span>
                  </div>
                  <div className="sysinfo-item">
                    <span className="sysinfo-label">数据目录</span>
                    <span className="sysinfo-value mono ellipsis" title={system.dataDir}>
                      {system.dataDir}
                    </span>
                  </div>
                  <div className="sysinfo-item">
                    <span className="sysinfo-label">启动器版本</span>
                    <span className="sysinfo-value">Hoshino {system.appVersion}</span>
                  </div>
                </div>
              ) : (
                <div className="muted-line">
                  <AlertCircle size={14} /> 还没拿到系统信息。
                  <button className="btn sm ghost" style={{ marginLeft: 8 }} onClick={() => void refreshSystem()}>
                    重新读取
                  </button>
                </div>
              )}
            </section>

            <section className="settings-section">
              <div className="card-title">
                <RefreshCw size={15} /> 启动器更新
              </div>
              <Field
                label="更新源"
                desc="填 GitHub 仓库（owner/repo）或一个返回版本信息的 HTTPS 清单地址；留空就不检查"
              >
                <input
                  className="input"
                  value={draft.updateFeed}
                  placeholder="例如 Meloong-Git/PCL 或 https://example.com/hoshino-update.json"
                  onChange={(e) => patch('updateFeed', e.target.value)}
                  spellCheck={false}
                />
              </Field>
              <Field label="启动时检查" desc="打开启动器时自动看一次有没有新版本">
                <button
                  className={`switch ${draft.autoCheckUpdate ? 'on' : ''}`}
                  onClick={() => patch('autoCheckUpdate', !draft.autoCheckUpdate)}
                  aria-pressed={draft.autoCheckUpdate}
                />
              </Field>
              <div className="row gap-8" style={{ marginTop: 4 }}>
                <button className="btn" onClick={() => void checkUpdate()} disabled={checkingUpdate}>
                  {checkingUpdate ? <Spinner size={14} /> : <RefreshCw size={14} />}
                  {checkingUpdate ? '检查中…' : '检查更新'}
                </button>
                {updateInfo?.hasUpdate && updateInfo.url && updateInfo.assetName && !downloadedPath && canInstallUpdate && (
                  <button className="btn primary" onClick={() => void downloadUpdate()} disabled={downloadingUpdate}>
                    {downloadingUpdate ? <Spinner size={14} /> : <Download size={14} />}
                    {downloadingUpdate ? '下载中…' : `下载 ${updateInfo.latestVersion}`}
                  </button>
                )}
                {updateInfo?.hasUpdate && updateInfo.url && !updateInfo.assetName && (
                  <button
                    className="btn ghost"
                    onClick={() => {
                      void navigator.clipboard?.writeText(updateInfo.url || '').then(
                        () => toast('下载页链接已复制，用浏览器打开就行', 'success'),
                        () => toast(updateInfo.url || '', 'info')
                      );
                    }}
                  >
                    复制下载页链接
                  </button>
                )}
                {downloadedPath && canInstallUpdate && (
                  <button className="btn primary" onClick={() => void runInstaller()} disabled={installingUpdate}>
                    {installingUpdate ? <Spinner size={14} /> : <RotateCcw size={14} />}
                    {installingUpdate ? '准备更新…' : '安装并重启'}
                  </button>
                )}
              </div>
              {updateError && <div className="field-error" style={{ marginTop: 8 }}>{updateError}</div>}
              {updateInfo && !updateError && (
                <div className="update-summary">
                  <div>
                    当前 <b>{updateInfo.currentVersion}</b>
                    {updateInfo.latestVersion && (
                      <>
                        {' '}· 最新 <b>{updateInfo.latestVersion}</b>
                      </>
                    )}
                  </div>
                  {updateInfo.hasUpdate ? (
                    <div className="muted-line" style={{ marginTop: 4 }}>
                      有新版本可以更新。{updateInfo.notes ? updateInfo.notes.slice(0, 180) : ''}
                    </div>
                  ) : (
                    <div className="muted-line" style={{ marginTop: 4 }}>已经是最新版本。</div>
                  )}
                  <div className="muted" style={{ marginTop: 5, fontSize: 11.5 }}>
                    {updateModeText}
                    {updateInfo.downloadDir ? (
                      <>
                        {' '}· 更新包目录：
                        <span className="mono" style={{ wordBreak: 'break-all' }}>{updateInfo.downloadDir}</span>
                      </>
                    ) : null}
                  </div>
                  {downloadedPath && (
                    <div className="muted" style={{ marginTop: 4, fontSize: 11.5 }}>
                      已下载：
                      <span className="mono" style={{ wordBreak: 'break-all' }}>{downloadedPath}</span>
                    </div>
                  )}
                  {downloadingUpdate && (
                    <div className="muted-line" style={{ marginTop: 4 }}>
                      更新包在「任务」里下载，完成后这里会出现「安装并重启」。
                    </div>
                  )}
                </div>
              )}
            </section>

            <div className="settings-foot">
              <span className="muted" style={{ fontSize: 11.5 }}>
                {dirty ? '有改动还没保存' : '所有设置都已保存'}
              </span>
              <span className="grow" />
              <button className="btn ghost" onClick={() => navigate('/downloads?tab=mod')}>
                去下载中心
              </button>
              <button className="btn primary" onClick={() => void save()} disabled={saving || !dirty}>
                {saving ? <Spinner size={15} /> : <Save size={15} />} 保存
              </button>
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={resetOpen}
        title="恢复默认设置？"
        sub="玩家名、内存、Java、下载源和外观都会回到初始值，游戏目录里的文件不会动。"
        confirmText="恢复默认"
        danger
        busy={resetting}
        onConfirm={() => void doReset()}
        onClose={() => setResetOpen(false)}
      />

      <ConfirmDialog
        open={removeTarget !== null}
        title="移除这个账户？"
        sub="只会删除本机保存的登录令牌或离线档案，不会影响游戏存档、版本文件和微软账号本身。移除正在使用的账户后会自动切换到下一个账户。"
        confirmText="移除"
        danger
        busy={removingAccount}
        onConfirm={() => void removeAccount()}
        onClose={() => setRemoveTarget(null)}
      />

      <MicrosoftLoginModal
        open={loginOpen}
        onClose={() => setLoginOpen(false)}
        onSuccess={(next) => {
          void refreshAccount();
          setLoginOpen(false);
          toast(`已登录微软账号 ${next.name}`, 'success');
        }}
      />
    </div>
  );
}
