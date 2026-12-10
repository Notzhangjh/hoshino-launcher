import { Minus, Square, X } from 'lucide-react';
import BrandMark from './BrandMark';
import { useApp } from '../state/AppContext';

export default function TitleBar() {
  const launcher = window.launcher;
  const { system } = useApp();
  const version = system?.appVersion || '0.2.6';
  return (
    <div className="titlebar">
      <div className="titlebar-brand">
        <BrandMark size={24} />
        Hoshino Launcher
        <span className="tag gold" style={{ marginLeft: 2 }}>
           {version} 预览版
        </span>
      </div>
      <div className="titlebar-spacer" />
      {launcher?.isElectron && (
        <div className="win-controls">
          <button className="win-btn" onClick={() => launcher.minimize()} title="最小化">
            <Minus size={15} />
          </button>
          <button className="win-btn" onClick={() => launcher.maximize()} title="最大化">
            <Square size={12} />
          </button>
          <button className="win-btn close" onClick={() => launcher.close()} title="关闭">
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
