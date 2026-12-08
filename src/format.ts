export const LOADER_LABEL: Record<string, string> = {
  vanilla: '原版',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
  liteloader: 'LiteLoader',
  optifine: 'OptiFine',
};

export const CONTENT_TYPE_LABEL: Record<string, string> = {
  mod: '模组',
  shader: '光影',
  resourcepack: '材质包',
  modpack: '整合包',
  datapack: '数据包',
  world: '存档',
};

export function loaderLabel(loader?: string | null) {
  if (!loader) return '原版';
  return LOADER_LABEL[loader.toLowerCase()] || loader;
}

export function loaderShort(loader?: string | null) {
  const l = (loader || 'vanilla').toLowerCase();
  if (l === 'vanilla') return 'Van';
  if (l === 'fabric') return 'Fab';
  if (l === 'forge') return 'For';
  if (l === 'neoforge') return 'Neo';
  if (l === 'quilt') return 'Qui';
  return l.slice(0, 3).toUpperCase();
}

export function loaderClass(loader?: string | null) {
  const l = (loader || 'vanilla').toLowerCase();
  return ['fabric', 'forge', 'neoforge', 'quilt', 'vanilla'].includes(l) ? l : 'vanilla';
}

export function shortPath(p?: string | null, max = 44) {
  if (!p) return '';
  return p.length > max ? `…${p.slice(-(max - 1))}` : p;
}
